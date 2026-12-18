#!/usr/bin/env bash
# Memulihkan database aplikasi turnamen di HOSTING DOMAINESIA dari backup VPS
# (file .sql.gz dari `npm run backup:vps`, atau .sql dari pg_dump --no-owner --no-privileges).
# Dipakai kalau VPS mati lama dan Domainesia menjadi tempat darurat. Panduan: docs/panduan/deploy-vps.md,
# bagian "Cadangan di Domainesia".
#
# Dijalankan di cPanel -> Terminal (bukan di VPS):
#   bash ~/pulihkan-database.sh --cek   ~/tournament-20261218-093509.sql.gz    # hanya memeriksa
#   bash ~/pulihkan-database.sh         ~/tournament-20261218-093509.sql.gz    # memulihkan
#
# Yang dilakukan: memeriksa berkas, mencadangkan database Domainesia yang sekarang, lalu dalam SATU
# transaksi mengosongkan tabel milik aplikasi dan mengimpor berkas. Kalau impor gagal, database lama
# kembali seperti semula (tidak ada keadaan setengah jadi).
#
# Aplikasi tournament-api dan tournament-web HARUS berstatus Stopped di Setup Node.js App
# selama skrip berjalan. Nyalakan setelah skrip menulis SELESAI.
#
# Pengaturan (opsional, lewat variabel lingkungan):
#   ENV_FILE    berkas .env API; bawaan ~/tournament-api/.env (alamat database diambil dari DATABASE_URL)
#   DATABASE_URL  alamat database langsung (menggantikan ENV_FILE)
#   BACKUP_DIR  tempat cadangan sebelum pemulihan; bawaan ~/backup-sebelum-pulih
set -euo pipefail

CEK_SAJA=0
PAKSA=0
FILE=""
for arg in "$@"; do
  case "$arg" in
    --cek) CEK_SAJA=1 ;;
    --paksa) PAKSA=1 ;;
    -*) echo "Pilihan tidak dikenal: $arg"; exit 1 ;;
    *) FILE="$arg" ;;
  esac
done
[[ -n "$FILE" ]] || { echo "Pemakaian: bash $0 [--cek] FILE.sql.gz"; exit 1; }
FILE="${FILE/#\~/$HOME}"
ENV_FILE="${ENV_FILE:-$HOME/tournament-api/.env}"
BACKUP_DIR="${BACKUP_DIR:-$HOME/backup-sebelum-pulih}"

gagal() { echo "GAGAL: $*" >&2; exit 1; }
command -v psql >/dev/null && command -v pg_dump >/dev/null || gagal "psql/pg_dump tidak ditemukan di server ini."

echo "==> 1/5 Memeriksa berkas $FILE"
[[ -s "$FILE" ]] || gagal "Berkas tidak ada atau kosong."
if [[ "$FILE" == *.gz ]]; then
  gzip -t "$FILE" 2>/dev/null || gagal "Berkas gzip rusak (unduhan atau unggahan terputus?)."
  baca() { gunzip -c "$FILE"; }
else
  baca() { cat "$FILE"; }
fi
# grep -c (bukan -q): -q menutup pipa lebih awal dan `pipefail` salah mengira itu kegagalan.
[[ "$(baca | tail -n 20 | grep -c 'database dump complete')" -ge 1 ]] || gagal "Berkas tidak lengkap: tidak ada penutup 'database dump complete'."
[[ "$(baca | grep -c '__drizzle_migrations')" -ge 1 ]] || gagal "Berkas tidak memuat tabel drizzle.__drizzle_migrations; API bisa menolak start."
echo "    berkas utuh ($(du -h "$FILE" | cut -f1))"

echo "==> 2/5 Memeriksa database Domainesia"
URL="${DATABASE_URL:-}"
if [[ -z "$URL" ]]; then
  [[ -f "$ENV_FILE" ]] || gagal "Tidak menemukan $ENV_FILE. Isi ENV_FILE=... atau DATABASE_URL=..."
  URL="$(grep -E '^DATABASE_URL=' "$ENV_FILE" | head -n 1 | cut -d= -f2- | tr -d '\r"')"
  [[ -n "$URL" ]] || gagal "DATABASE_URL tidak ada di $ENV_FILE."
fi
sql() { psql "$URL" -X -At -v ON_ERROR_STOP=1 "$@"; }
sql -c "select 1" >/dev/null 2>&1 || gagal "Tidak bisa terhubung ke database (password atau alamat di DATABASE_URL salah?)."
RINGKAS="select 'migrasi ' || (select count(*) from drizzle.__drizzle_migrations) || ', pemain ' || (select count(*) from players) || ', turnamen ' || (select count(*) from tournaments) || ', pertandingan ' || (select count(*) from matches)"
echo "    sekarang di Domainesia : $(sql -c "$RINGKAS" 2>/dev/null || echo 'kosong atau belum bermigrasi')"
AKTIF="$(sql -c "select count(*) from pg_stat_activity where datname = current_database() and usename = current_user and pid <> pg_backend_pid()")"
if [[ "$AKTIF" != "0" && "$PAKSA" != "1" ]]; then
  gagal "Ada $AKTIF koneksi lain ke database. Hentikan tournament-api dan tournament-web di Setup Node.js App, tunggu semenit, lalu ulangi."
fi

if [[ "$CEK_SAJA" == "1" ]]; then
  echo
  echo "Mode --cek: berkas dan database siap. Tidak ada yang diubah."
  exit 0
fi

echo "==> 3/5 Mencadangkan database Domainesia yang sekarang"
mkdir -p "$BACKUP_DIR"
LAMA="$BACKUP_DIR/domainesia-$(date +%Y%m%d-%H%M%S).sql.gz"
pg_dump "$URL" --no-owner --no-privileges | gzip > "$LAMA"
[[ -s "$LAMA" ]] || gagal "Cadangan database sekarang kosong; dibatalkan, tidak ada yang diubah."
echo "    $LAMA"

# Hanya objek milik user aplikasi di skema public dan drizzle yang dihapus (tanpa perlu hak superuser).
read -r -d '' KOSONGKAN <<'SQL' || true
SET client_min_messages = warning;
DO $kosongkan$
DECLARE r record;
BEGIN
  FOR r IN SELECT n.nspname AS s, c.relname AS o FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname IN ('public', 'drizzle') AND c.relkind IN ('r', 'p') AND pg_get_userbyid(c.relowner) = current_user LOOP
    EXECUTE format('DROP TABLE IF EXISTS %I.%I CASCADE', r.s, r.o);
  END LOOP;
  FOR r IN SELECT n.nspname AS s, c.relname AS o FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname IN ('public', 'drizzle') AND c.relkind IN ('v', 'm') AND pg_get_userbyid(c.relowner) = current_user LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.s, r.o);
  END LOOP;
  FOR r IN SELECT n.nspname AS s, c.relname AS o FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname IN ('public', 'drizzle') AND c.relkind = 'S' AND pg_get_userbyid(c.relowner) = current_user LOOP
    EXECUTE format('DROP SEQUENCE IF EXISTS %I.%I CASCADE', r.s, r.o);
  END LOOP;
  FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname IN ('public', 'drizzle') AND p.prokind IN ('f', 'p') AND pg_get_userbyid(p.proowner) = current_user
             AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e') LOOP
    EXECUTE 'DROP ROUTINE IF EXISTS ' || r.sig || ' CASCADE';
  END LOOP;
  FOR r IN SELECT n.nspname AS s, t.typname AS o FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
           WHERE n.nspname IN ('public', 'drizzle') AND t.typtype IN ('e', 'd') AND pg_get_userbyid(t.typowner) = current_user LOOP
    EXECUTE format('DROP TYPE IF EXISTS %I.%I CASCADE', r.s, r.o);
  END LOOP;
END
$kosongkan$;
DROP SCHEMA IF EXISTS drizzle CASCADE;
SQL

echo "==> 4/5 Mengosongkan dan mengimpor (satu transaksi; gagal = database lama utuh)"
if ! { echo "BEGIN;"; printf '%s\n' "$KOSONGKAN"; baca; echo "COMMIT;"; } 2>/dev/null | psql "$URL" -X -q -v ON_ERROR_STOP=1 >/dev/null; then
  echo "GAGAL: impor berhenti. Database Domainesia dikembalikan seperti sebelum skrip dijalankan." >&2
  echo "       Cadangan sebelum pemulihan tetap ada di $LAMA" >&2
  exit 1
fi

echo "==> 5/5 Memeriksa hasil"
echo "    sekarang di Domainesia : $(sql -c "$RINGKAS")"
echo "    perubahan terakhir di audit log : $(sql -c "select coalesce(max(occurred_at)::text, '-') from audit_log")"
cat <<SELESAI

SELESAI. Database Domainesia sama dengan isi $FILE.
Skor dan data setelah backup itu dibuat TIDAK ikut. Cocokkan "perubahan terakhir di audit log" di atas
dengan aktivitas terakhir yang Anda ingat.

Berikutnya: nyalakan tournament-api lalu tournament-web di Setup Node.js App. Migrasi yang kurang
dijalankan otomatis saat API start.
Cadangan sebelum pemulihan ini: $LAMA
SELESAI
