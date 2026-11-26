# Panduan pindah ke VPS (untuk penonton ramai)

Panduan ini untuk memindahkan aplikasi dari shared hosting (cPanel) ke **VPS**, supaya skor langsung
memakai **WebSocket** dan kuat untuk puluhan sampai ratusan penonton.

Tidak perlu paham server. Cukup ikuti urutannya dan salin-tempel perintahnya.

## Gambaran besarnya

**Sekarang:** web, API, dan database ada di shared hosting. Semua penonton menekan satu server yang
dipakai bersama banyak akun lain, dan WebSocket ditolak.

**Sesudah pindah:** satu VPS berisi web, API, dan database. Penonton masuk lewat satu alamat saja
(`https://tournament.badminhub.my.id`). nginx membagi lalu lintas ke web dan API, termasuk WebSocket.

```
Penonton / wasit
      │ HTTPS
    nginx  ──/socket.io  → API (port 3002) ─┐
      │    ──/api/…      → API (port 3002) ─┼→ PostgreSQL (hanya dari server ini)
      └────  lainnya     → Web (port 3001)  ┘
```

Yang berubah di kode sudah selesai dan sudah ada di folder `ops/` (skrip siap pakai). Anda tinggal menjalankannya.

> **Tentang pengujian:** perubahan kode API sudah diuji otomatis dan dengan uji beban lokal. Skrip server
> (`ops/vps/*.sh`) **belum pernah dijalankan di VPS sungguhan**, karena VPS-nya belum ada. Pindahkan
> **jauh sebelum** hari turnamen dan lakukan uji beban dulu (Langkah 11).

---

## Langkah 0 — Yang perlu disiapkan

| Hal | Keterangan |
|---|---|
| **VPS** | Ubuntu **24.04 LTS** (atau 22.04), minimal **2 vCPU, 2 GB RAM**, SSD 40 GB. Lokasi Indonesia atau Singapura. Cek harga terbaru di penyedia. |
| **Akses DNS** | Untuk mengubah alamat `tournament.badminhub.my.id` ke VPS. Domain ada di akun cPanel teman Anda: menu **Zone Editor**. Anda butuh dia atau akses akunnya. |
| **Komputer Windows** | Dengan PowerShell (sudah ada `ssh` dan `scp` di Windows 10/11). |
| **Waktu** | Sekitar 1–2 jam. Hari pindah sebaiknya di **luar jam pertandingan**. |

Setelah membeli VPS, penyedia memberi Anda: **alamat IP** (contoh `103.xx.xx.xx`), **user `root`**, dan **password**. Catat.

> Akun VPS sebaiknya atas nama Anda sendiri atau yang jelas siapa pemegangnya. Pemegang akun punya kendali penuh atas data turnamen.

---

## Langkah 1 — Siapkan VPS (sekali saja)

Buka **PowerShell** di folder proyek (`d:\Rifqi\tournament-badminton-management`).

**1a. Kirim skrip ke VPS** (ganti `IP` dengan alamat IP VPS Anda):

```powershell
ssh root@IP "mkdir -p /root/ops"
scp ops\vps\* root@IP:/root/ops/
```

Pertanyaan "Are you sure you want to continue connecting?" jawab `yes`, lalu masukkan password root.

**1b. Masuk ke VPS dan jalankan skrip penyiapan:**

```powershell
ssh root@IP
```
```bash
bash /root/ops/setup-server.sh
```

Tunggu sampai muncul tulisan **SELESAI** (beberapa menit). Skrip ini memasang Node.js, PostgreSQL, nginx, pm2
(pengawas yang menghidupkan aplikasi kalau mati), firewall, memori cadangan, dan backup harian.

**1c. Catat password database** yang dibuat otomatis:

```bash
cat /root/tournament-db-password.txt
```

Salin isinya (huruf dan angka acak). Anda butuh di Langkah 4.

**1d. Buat password untuk user aplikasi** (user `tournament`, bukan root):

```bash
passwd tournament
```

Keluar dari VPS dengan `exit`.

---

## Langkah 2 — Ekspor database dari hosting lama

Lakukan di **phpPgAdmin** (yang Anda buka tadi). Untuk latihan, bisa dilakukan sekarang. Untuk hari pindah, **ulangi di Langkah 8** supaya data terbaru ikut.

1. Klik database **badminhu_badminton_tournament** di kiri.
2. Klik tab **Export** (kanan atas).
3. Pilih **Structure and data** dan format **SQL**. Opsi lain biarkan seperti bawaan.
4. Pilih **Download** (bukan "Show"), lalu klik **Export**.
5. Simpan file `.sql` itu, misalnya di `D:\Rifqi\tournament.sql`.

> Pastikan hasil ekspor mencakup tabel `drizzle.__drizzle_migrations` (riwayat pembaruan struktur database).
> Cek dengan membuka file `.sql` dan mencari kata `__drizzle_migrations`. Kalau tidak ada, **berhenti dan kabari saya**,
> karena API bisa menolak start.

---

## Langkah 3 — Bersihkan file ekspor lalu masukkan ke VPS

File ekspor menyebut pemilik lama (`badminhu`) yang tidak ada di VPS. Baris-baris itu dibuang dulu.

```powershell
# Di PowerShell, di folder tempat file .sql berada:
(Get-Content D:\Rifqi\tournament.sql) | Where-Object { $_ -notmatch 'OWNER TO' -and $_ -notmatch '^(GRANT|REVOKE) ' } | Set-Content D:\Rifqi\tournament-clean.sql -Encoding utf8
scp D:\Rifqi\tournament-clean.sql tournament@IP:~/upload/
```

Masuk ke VPS sebagai user aplikasi dan impor (ganti `PASSWORD` dengan password dari 1c):

```powershell
ssh tournament@IP
```
```bash
psql "postgresql://tournament_app:PASSWORD@127.0.0.1:5432/tournament" -f ~/upload/tournament-clean.sql
```

**Cek hasilnya** (harus ada angka, bukan error):

```bash
psql "postgresql://tournament_app:PASSWORD@127.0.0.1:5432/tournament" -c "select count(*) as pemain from players;" -c "select count(*) as migrasi from drizzle.__drizzle_migrations;"
```

Angka **migrasi** seharusnya **19**. Beberapa baris `ERROR` soal `role` atau `extension` saat impor boleh diabaikan
selama dua angka di atas keluar.

---

## Langkah 4 — Buat paket aplikasi di komputer Anda

1. Buka file **`.env.vps`** di folder proyek (sudah saya siapkan; isinya turunan `.env.production`).
2. Ganti `GANTI_PASSWORD_DB` di baris `DATABASE_URL` dengan password dari Langkah 1c.
3. Jalankan di PowerShell (folder proyek):

```powershell
npm run deploy:build -- --env .env.vps --out deploy-vps
```

Hasilnya dua file di folder **`deploy-vps`**: `tournament-api.zip` dan `tournament-web.zip`.
Folder `deploy/` (paket untuk cPanel) tidak tersentuh.

> `.env.vps` berisi rahasia (kunci login, kunci TMS). Jangan dikirim ke siapa pun dan jangan di-commit
> (sudah otomatis diabaikan git).

---

## Langkah 5 — Pasang aplikasi di VPS

```powershell
scp deploy-vps\tournament-api.zip deploy-vps\tournament-web.zip tournament@IP:~/upload/
ssh tournament@IP
```
```bash
bash ~/ops/update-app.sh
```

Kalau berhasil, akhir tampilannya memuat dua aplikasi berstatus **online** dan tulisan **API sehat.**
Saat pertama kali start, API menjalankan pembaruan struktur database sendiri (`MIGRATE_ON_START=true`).

Kalau ada error: `pm2 logs tournament-api --lines 50`.

---

## Langkah 6 — Pasang nginx

Langkah ini dan Langkah 8 butir 3 dan 7 dijalankan sebagai **root** (user `tournament` sengaja tidak diberi
hak admin). Dari PowerShell: `ssh root@IP`, lalu:

```bash
cp /home/tournament/ops/nginx-tournament.conf /etc/nginx/sites-available/tournament
ln -sf /etc/nginx/sites-available/tournament /etc/nginx/sites-enabled/tournament
rm -f /etc/nginx/sites-enabled/default
nginx -t && systemctl reload nginx
```

`nginx -t` harus menulis **syntax is ok** dan **test is successful**.

**Uji dari komputer Anda sebelum DNS diubah** (pura-pura memakai nama domain):

```powershell
curl.exe -s -H "Host: tournament.badminhub.my.id" http://IP/health
curl.exe -s -o NUL -w "%{http_code}\n" -H "Host: tournament.badminhub.my.id" http://IP/
```

Yang pertama harus mengembalikan `{"data":{"status":"ok"...`, yang kedua `200`.

---

## Langkah 7 — Persiapan DNS (sehari sebelum pindah)

Di **cPanel → Zone Editor** domain `badminhub.my.id`, cari dua baris:

- `tournament.badminhub.my.id`
- `api.tournament.badminhub.my.id`

Turunkan **TTL** keduanya menjadi **300** (5 menit) dan simpan. Dengan begitu perpindahan nanti cepat terasa di semua perangkat.
**Jangan ubah IP-nya dulu.**

---

## Langkah 8 — Hari pindah

Pilih waktu tanpa pertandingan. Urutannya penting supaya tidak ada skor yang hilang.

1. **Beri tahu wasit dan panitia**: berhenti input skor dan jangan ubah data selama pindahan.
2. **Ekspor ulang database** dari phpPgAdmin (Langkah 2), lalu bersihkan (Langkah 3).
3. **Kosongkan database di VPS lalu impor yang baru.**

   Sebagai **user `tournament`** (hentikan API dulu):
   ```bash
   pm2 stop tournament-api
   ```
   Sebagai **root** (ganti database dengan yang kosong):
   ```bash
   sudo -u postgres psql -c "DROP DATABASE tournament;" -c "CREATE DATABASE tournament OWNER tournament_app;"
   ```
   Kembali sebagai **user `tournament`** (impor, cek angkanya seperti Langkah 3, lalu nyalakan API):
   ```bash
   psql "postgresql://tournament_app:PASSWORD@127.0.0.1:5432/tournament" -f ~/upload/tournament-clean.sql
   pm2 start tournament-api
   ```
4. **Alihkan DNS**: di Zone Editor, ubah **kedua** baris tadi ke **IP VPS**. Tipe `A`.
5. **Hentikan aplikasi di hosting lama** (cPanel → Setup Node.js App → **Stop** untuk web dan API), supaya
   tidak ada yang tanpa sengaja menulis ke database lama.
6. Tunggu 5–10 menit. Cek dari PowerShell sampai alamat berubah ke IP VPS:
   ```powershell
   nslookup tournament.badminhub.my.id
   ```
7. **Pasang HTTPS** (sebagai **root**; ganti email Anda):
   ```bash
   certbot --nginx -d tournament.badminhub.my.id -d api.tournament.badminhub.my.id --redirect -m emailanda@contoh.com --agree-tos -n
   ```

---

## Langkah 9 — Pastikan semuanya jalan

1. Buka `https://tournament.badminhub.my.id`. Halaman publik muncul.
2. **Login admin**, lalu cek tab Pertandingan.
3. Dari HP wasit: buka `/scorer`, input beberapa poin. Layar publik di HP lain harus ikut berubah dalam hitungan detik.
4. Pastikan WebSocket jalan, dari PowerShell:
   ```powershell
   node ops\loadtest\spectators.mjs --url https://tournament.badminhub.my.id --viewers 20 --seconds 15
   ```
   Di hasil, baris **"lewat WebSocket"** harus berisi hampir semua penonton (bukan "HTTP polling").

---

## Langkah 10 — Rapikan setelah pindah

- Backup otomatis berjalan tiap jam 02.00 dan disimpan di `~/backups` (14 hari terakhir). Coba satu kali manual:
  ```bash
  bash ~/ops/backup-database.sh
  ```
- Salin satu file backup ke komputer Anda sesekali:
  ```powershell
  scp tournament@IP:~/backups/tournament-*.sql.gz D:\Rifqi\backup\
  ```
- Hosting lama jangan dihapus dulu selama 1–2 minggu, sebagai cadangan.

---

## Langkah 11 — Uji beban sebelum turnamen

Lakukan di luar jam pertandingan. Contoh meniru 200 penonton selama 90 detik:

```powershell
node ops\loadtest\spectators.mjs --url https://tournament.badminhub.my.id --slug NAMA-TURNAMEN-DI-URL --viewers 200 --seconds 90
```

Hasilnya menampilkan jumlah koneksi, waktu jawab, dan kesimpulan. Yang diharapkan:
- Hampir semua koneksi **lewat WebSocket**.
- **p95 di bawah 1500 ms**, tidak ada jawaban 5xx, tidak ada 429.
- Penonton palsu semuanya datang dari satu komputer (satu IP). Karena itu batas per IP bisa tampak sebagai 429,
  padahal penonton sungguhan datang dari banyak IP. Batasnya diatur di `.env.vps` (`PUBLIC_RATE_LIMIT_PER_MINUTE`).

Sambil uji, di VPS pantau beban: `htop` (keluar dengan `q`) atau `pm2 monit`.
Kalau CPU terus di atas 80% atau memori hampir penuh, naikkan paket VPS.

### Uji "hari H" di shared hosting (dengan rem otomatis)

`ops/loadtest/gameday.mjs` meniru campuran hari H: penonton polling yang dinaikkan bertahap, sambungan realtime
staf (HP wasit + monitor), dan sebagian permintaan yang memaksa baca database (meniru perubahan skor). Entry
Processes dibaca dari cPanel tiap 5 detik, dan uji **berhenti sendiri** bila Entry Processes mencapai batas
`--stop-ep` (bawaan 16 dari 20) atau lebih dari 5% permintaan gagal.

```powershell
$env:CPANEL_HOST="pisa.id.rapidplex.com"; $env:CPANEL_USER="NAMA-USER-CPANEL"; $env:CPANEL_PASS="KATA-SANDI"
node opsloadtestgameday.mjs --api https://api.tournament.badminhub.my.id --slug NAMA-TURNAMEN --viewers 50,100,200,300 --stage 60 --sockets 5 --miss 0.1
```

Hasil per tahap: permintaan per detik, waktu jawab (p50/p95), cache (HIT / STALE / MISS), persentase gagal
(429, 5xx, timeout), dan Entry Processes tertinggi. **Paling bermakna bila turnamennya sedang punya pertandingan
berstatus "sedang main"**; tanpa itu daftar live kosong dan sangat murah. Jalankan di luar jam pertandingan.

---

## Update aplikasi di kemudian hari

Setiap ada perubahan kode:

```powershell
npm run deploy:build -- --env .env.vps --out deploy-vps
scp deploy-vps\tournament-api.zip deploy-vps\tournament-web.zip tournament@IP:~/upload/
ssh tournament@IP "bash ~/ops/update-app.sh"
```

Versi sebelumnya tersimpan di `~/app/api.old` dan `~/app/web.old`. Untuk kembali, di VPS:

```bash
cd ~/app && rm -rf api web && mv api.old api && mv web.old web && pm2 reload ~/ops/ecosystem.config.cjs
```

---

## Kalau ada masalah

| Gejala | Yang dicek |
|---|---|
| Situs tidak terbuka | `pm2 status` (keduanya harus *online*), lalu `nginx -t` (sebagai root) |
| Error 502 | Aplikasi mati: `pm2 logs tournament-api --lines 50` |
| API tidak mau start | Biasanya database: cek `DATABASE_URL` di `~/app/api/.env` dan angka migrasi (Langkah 3) |
| Login berhasil lalu langsung keluar | Alamat harus HTTPS (cookie login hanya dikirim lewat HTTPS) |
| Skor di layar publik terlambat | Jalankan uji beban dan lihat apakah koneksi lewat WebSocket |
| Ingin kembali ke hosting lama | Kembalikan IP di Zone Editor ke IP lama dan **Start** lagi aplikasi di cPanel. Data baru yang masuk di VPS tidak ikut kembali otomatis; ekspor dulu dengan `pg_dump`. |

Perintah berguna di VPS:

```bash
pm2 status                       # status aplikasi
pm2 logs tournament-api          # log API (Ctrl+C untuk keluar)
pm2 restart tournament-api       # mulai ulang API
systemctl status nginx           # status nginx (sebagai root)
df -h                            # sisa disk
free -h                          # sisa memori
```

---

## Sementara masih di hosting lama

Perbaikan berikut berlaku di shared hosting sekarang dan tidak perlu menunggu VPS.

1. **Batas permintaan penonton dinaikkan.** Sebelumnya halaman publik dibatasi **120 permintaan per menit per IP**,
   dan di hosting sekarang **semua penonton dianggap satu IP**. Akibatnya, begitu penonton cukup banyak, semuanya kena
   "Terlalu banyak permintaan". Nilainya sekarang diatur lewat `PUBLIC_RATE_LIMIT_PER_MINUTE` (diisi **6000**
   di `.env.production`).
2. **Jawaban halaman publik disimpan 3 detik di memori** dan otomatis dikosongkan setiap ada perubahan skor. Seratus
   penonton yang membuka halaman yang sama tidak lagi membuat seratus pembacaan database.
3. **Penonton yang tidak login tidak membuka koneksi realtime** (`NEXT_PUBLIC_PUBLIC_LIVE=polling`). Mereka mengambil skor
   tiap 5 detik dengan permintaan yang langsung selesai. Di shared hosting, koneksi realtime berjalan lewat long-polling:
   tiap penonton menahan satu sambungan terus-menerus, dan ratusan sambungan seperti itu bisa menghabiskan jatah server
   bersama (lalu wasit pun ikut gagal). Wasit, monitor, dan admin (yang login) tetap memakai realtime.
4. **Satu permintaan untuk semua pertandingan yang sedang main** di halaman jadwal turnamen, bukan satu per pertandingan.
   Pertandingan yang selesai berhenti diambil, dan pertandingan yang baru mulai tetap muncul sendiri.
5. **Skor penonton dibaca langsung dari server API** (`NEXT_PUBLIC_PUBLIC_API_BASE_URL`), tanpa singgah di server web.

Untuk memakainya: `npm run deploy:build`, unggah ulang **kedua** file (`tournament-api.zip` dan `tournament-web.zip`)
seperti biasa, lalu restart kedua aplikasi di cPanel.

Saat pindah ke VPS nanti, `.env.vps` sengaja tidak memakai mode polling: di VPS semua orang memakai WebSocket.

---

## Kalau hari H server kena 429 atau 500

### Yang sudah otomatis

Kalau server menjawab **429** (terlalu banyak permintaan), **5xx** (server error), atau tidak bisa
dihubungi, halaman penonton **berhenti bertanya sebentar**. Jedanya 5 → 10 → 20 → 40 → 60 detik,
naik setiap kali gagal berturut-turut. Jedanya juga tidak lebih pendek dari waktu tunggu yang diminta
server (`Retry-After`), dan setiap penonton mendapat tambahan jeda acak supaya tidak kembali bersamaan.
Begitu satu permintaan berhasil, jedanya kembali normal (tiap 5 detik). Selama jeda, penonton tetap
melihat skor terakhir beserta keterangan "Server sedang sibuk / bermasalah" dan jam pembaruan terakhir.

Wasit, meja, monitor, dan admin memakai jalur dan batas sendiri. Skor wasit tersimpan di HP dulu, jadi
**skor resmi tidak hilang** walaupun server sempat error. Skor itu dikirim ulang otomatis.

### Pastikan server bisa membedakan penonton (`TRUST_PROXY`)

Batas permintaan dihitung **per alamat IP**. Kalau API berada di belakang proxy dan `TRUST_PROXY` tidak
diisi, server melihat **semua penonton sebagai satu IP** (alamat proxy), sehingga semua penonton berbagi
satu jatah. Satu penonton yang sedang menonton pertandingan live mengirim sekitar 12 permintaan per menit.
Dengan `PUBLIC_RATE_LIMIT_PER_MINUTE=6000`, jatah bersama itu habis di sekitar **500 penonton**.

| Tempat | `TRUST_PROXY` |
|---|---|
| VPS dengan nginx dari panduan ini | `1` (sudah diisi di `.env.vps`) |
| Cloudflare (proxy oranye) → nginx → API | tetap `1`, **dan** nginx harus diajari membaca IP asli dari Cloudflare (`set_real_ip_from` untuk daftar IP Cloudflare + `real_ip_header CF-Connecting-IP;`). Tanpa itu semua penonton terlihat sebagai IP Cloudflare. |
| Shared hosting (cPanel) | **kosongkan**. Proxy hosting tidak bisa dipercaya, jadi semua penonton memang berbagi satu jatah; naikkan `PUBLIC_RATE_LIMIT_PER_MINUTE` sesuai perkiraan penonton (penonton × 12, lalu dikali 2 untuk cadangan). |

Jangan mengisi angka yang lebih besar dari jumlah proxy sebenarnya: pengunjung bisa memalsukan IP-nya
untuk menghindari batas.

**Cara cek** apakah penonton sudah dibedakan: jalankan perintah ini dari WiFi rumah, lalu dari HP yang
memakai data seluler (atau minta teman), hampir bersamaan:

```powershell
curl.exe -s -D - -o NUL https://api.tournament.badminhub.my.id/api/v1/public/tournaments | findstr /i ratelimit-remaining
```

Kalau angkanya **turun bersambung** antar jaringan (misalnya 5998 lalu 5997), semua penonton masih
berbagi satu jatah. Kalau masing-masing mulai dari angka tinggi sendiri, penonton sudah dibedakan.

Catatan: penonton yang memakai **WiFi venue yang sama** biasanya keluar lewat satu IP publik. Mereka
berbagi jatah satu IP; itu sebabnya batas publik sengaja dibuat besar.

### Saklar darurat skor live penonton

Di **Meja panggil** (dan di halaman detail turnamen) ada kartu **Saklar darurat skor live penonton**:

| Pilihan | Penonton | Beban ke server |
|---|---|---|
| **Normal** | Skor diperbarui tiap 5 detik | Biasa |
| **Hemat** | Skor diperbarui tiap 30 detik | Sekitar 6× lebih ringan |
| **Hentikan** | Tampil "Skor live dihentikan sementara oleh panitia"; jadwal dan bagan tetap bisa dibuka | Hampir nol: dijawab dari memori tanpa membuka database, penonton hanya mengecek sekali per menit |

- Pilih **Selama** (15, 30, atau 60 menit) sebelum menekan **Hemat**/**Hentikan** supaya kembali normal sendiri.
  Bawaannya "sampai dibuka lagi".
- Berlaku untuk penonton yang sedang membuka halaman, tanpa perlu memuat ulang (paling lama sekitar satu menit).
- Wasit, meja, monitor lapangan, dan admin **tidak terpengaruh**.
- Setiap perubahan tercatat di audit log.

**Pemilik server** juga bisa menghentikan atau memperlambat skor live **semua turnamen** sekaligus lewat
`.env` API: `PUBLIC_LIVE_MODE=PAUSED` (atau `SLOW`), lalu restart API. Penonton mendapat yang paling ketat dari
saklar server dan saklar turnamen. Kosongkan lagi lalu restart untuk kembali normal.

### Batas "Entry Processes" di shared hosting (20 slot)

Di cPanel → **Resource Usage**, baris **Entry Processes** menunjukkan berapa permintaan yang diproses
**bersamaan** oleh akun hosting. Batasnya **20**, dibagi untuk semua situs di akun itu. Kalau penuh, permintaan
berikutnya ditolak dengan 503/508.

**Hasil pengukuran** (sambungan realtime ke API produksi, dibuka lalu ditutup):

| Sambungan realtime terbuka | Entry Processes |
|---|---|
| 0 | 2–3 |
| 4 | 6 |
| 8 | 9–10 |
| ditutup semua | 1 |

Jadi **setiap sambungan realtime yang terbuka menahan 1 slot terus-menerus**.

**Pembagian yang dipakai** (`NEXT_PUBLIC_ADMIN_LIVE=polling`, sudah diisi di `.env.production`):
- **HP wasit dan monitor lapangan tetap realtime penuh**, tanpa tunda. Hanya halaman `/scorer` dan `/monitor` yang menahan sambungan.
- **Layar admin (meja panggil, jadwal, bagan, dst.) tidak menahan slot.** Tiap tab bertanya ke server tiap 2 detik
  "ada perubahan apa sejak nomor sekian?" (satu permintaan kecil yang dijawab dari memori, selesai dalam beberapa
  milidetik), lalu memuat ulang data hanya kalau memang ada perubahan. Jadi tampilan di laptop meja tertunda
  paling lama sekitar 2 detik; panggilan ke HP wasit dan skor di monitor tidak ikut tertunda, karena memakai
  sambungan masing-masing.
- Berapa pun tab admin yang dibuka, tidak ada slot tambahan.

Contoh hari H: 4 HP wasit + 1 monitor = **5 slot**, ditambah 2–3 slot dasar, jadi terpakai **±8 dari 20** dan
sisa **±12 slot** untuk penonton, halaman yang dibuka, dan simpan skor.

- **Satu monitor yang menampilkan 4 lapangan = 1 tab = 1 slot.** Empat monitor di empat perangkat = 4 slot.
- Tutup tab wasit dan monitor yang tidak dipakai.
- Setelah menaikkan versi, ukur ulang: buka halaman admin dan wasit seperti hari H lalu lihat **Entry Processes** di Resource Usage.
- Penonton biasa **tidak** menahan slot (mereka polling, tiap permintaan selesai dalam beberapa milidetik),
  tetapi permintaan mereka tetap berebut sisa slot saat sangat ramai. Di situlah **Hemat/Hentikan** dan Cloudflare membantu.

### Cloudflare di depan domain (opsional, belum diuji di domain ini)

API sudah mengirim header `Cache-Control: public, max-age=0, s-maxage=3` pada jawaban publik yang berhasil
(dan `no-store` untuk semua jawaban gagal, termasuk "live dihentikan"). Dengan Cloudflare, jawaban yang sama
dipakai ulang selama 3 detik untuk semua penonton **tanpa menyentuh hosting**, jadi tidak memakai slot.
Hasilnya paling besar kalau penonton ratusan. Jawaban data bisa tertinggal sampai 3 detik lebih lama dari tanpa
Cloudflare. Pembaruan karena event realtime tidak terpengaruh (alamatnya diberi nomor revisi).

> **Temuan di produksi (26 Nov 2026):** proxy Domainesia di depan `api.tournament.badminhub.my.id` **menimpa**
> header itu menjadi `Cache-Control: no-store, no-cache, must-revalidate, max-age=0` (`X-Cache-Status: BYPASS`).
> Selama itu terjadi, aturan Cloudflare "Use cache-control header if present" **tidak akan menyimpan apa pun**.
> Sebelum memasang Cloudflare, tanyakan ke CS Domainesia: *"Kenapa header Cache-Control dari aplikasi Node.js di
> subdomain api.tournament.badminhub.my.id diganti menjadi no-store, dan bisakah NGINX caching diaktifkan untuk
> subdomain itu dengan menghormati header s-maxage dari aplikasi?"* Kalau Domainesia mengaktifkannya, cache
> nginx mereka sendiri sudah menolong tanpa Cloudflare (halaman web di `tournament.badminhub.my.id` sudah
> berstatus cache `MISS/HIT`, artinya fitur itu ada di akun ini).

Langkah (lakukan **minimal 2–3 hari sebelum acara**, jangan di hari H):

1. Daftar Cloudflare (paket gratis) dan tambahkan domain `badminhub.my.id`. Cloudflare menyalin record DNS yang ada.
   **Periksa semuanya**, terutama record email (`MX`, `mail`, SPF/DKIM): biarkan berstatus **DNS only** (awan abu-abu).
2. Di Domainesia, ganti **nameserver** domain ke dua nameserver yang diberikan Cloudflare.
3. Di Cloudflare → **SSL/TLS**, pilih mode **Full (strict)**.
4. Di **Caching → Cache Rules**, buat aturan: *Hostname* sama dengan `api.tournament.badminhub.my.id` **dan** *URI Path*
   diawali `/api/v1/public/` → **Eligible for cache**, *Edge TTL*: **Use cache-control header if present, bypass cache if not**.
5. Cek: `curl.exe -sI "https://api.tournament.badminhub.my.id/api/v1/public/tournaments"`. Panggil dua kali; yang kedua
   harus memuat `cf-cache-status: HIT`.

Kalau ada yang aneh, matikan awan oranye (jadi DNS only) di Cloudflare untuk kembali seperti semula.

### Langkah saat terjadi

1. **Pastikan wasit dan meja tetap bisa input skor.** Itu yang penting; penonton boleh tertinggal sebentar.
   Kalau server mulai lambat, tekan **Hemat**; kalau wasit sudah ikut gagal menyimpan, tekan **Hentikan**.
2. **Lihat jenis errornya** di log API (`pm2 logs tournament-api --lines 100` di VPS, atau log aplikasi di cPanel).
   - **Banyak 429 (`RATE_LIMITED`)**: naikkan `PUBLIC_RATE_LIMIT_PER_MINUTE` di `.env` API (misalnya ke `20000`), lalu
     restart API saja (`pm2 restart tournament-api`). Tidak perlu build ulang. Data tidak hilang.
   - **Banyak 500/502/503**: server kehabisan tenaga (CPU, memori, atau koneksi database). Cek `pm2 monit` / `htop`.
     Kalau penuh terus, naikkan paket VPS. Di shared hosting, jalan cepatnya adalah saklar darurat (**Hentikan**)
     dan menampilkan skor di layar monitor venue.
3. **Setelah turnamen**, jalankan uji beban (Langkah 11) dengan jumlah penonton yang terlihat di hari H,
   supaya turnamen berikutnya sudah tahu batasnya.
