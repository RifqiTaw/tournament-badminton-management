#!/usr/bin/env bash
# Mengganti database aplikasi di VPS dengan file dump (.sql atau .sql.gz dari backup), hasil
# pg_dump --no-owner --no-privileges. Database VPS yang sekarang dicadangkan dulu ke ~tournament/backups.
# Juga dipakai di VPS baru yang aplikasinya belum dipasang (pemulihan darurat).
#
# Jalankan dengan sudo:   sudo bash restore-database.sh /home/tournament/upload/tournament.sql
set -euo pipefail

[[ $EUID -eq 0 ]] || { echo "Jalankan dengan sudo: sudo bash $0 FILE.sql"; exit 1; }
DUMP="${1:?Sebutkan file dump, mis. /home/tournament/upload/tournament.sql}"
APP_USER=tournament
DB_NAME=tournament
DB_USER=tournament_app

[[ -s "$DUMP" ]] || { echo "File $DUMP tidak ada atau kosong."; exit 1; }
if [[ "$DUMP" == *.gz ]]; then
  PLAIN="$(mktemp)"
  trap 'rm -f "$PLAIN"' EXIT
  gunzip -c "$DUMP" > "$PLAIN" || { echo "File $DUMP rusak (gzip tidak bisa dibuka)."; exit 1; }
  DUMP="$PLAIN"
fi
tail -c 500 "$DUMP" | grep -q "database dump complete" \
  || { echo "File $DUMP tidak lengkap (tidak ada penutup 'database dump complete')."; exit 1; }
grep -q "__drizzle_migrations" "$DUMP" \
  || { echo "File $DUMP tidak memuat drizzle.__drizzle_migrations; API bisa menolak start."; exit 1; }

export PGPASSWORD="$(cat /root/tournament-db-password.txt)"
as_app() { sudo -u "$APP_USER" -H "$@"; }

HAS_APP=0
as_app pm2 describe tournament-api >/dev/null 2>&1 && HAS_APP=1

echo "==> 1/5 Menghentikan API"
as_app pm2 stop tournament-api >/dev/null || true

echo "==> 2/5 Mencadangkan database VPS saat ini"
BACKUP="/home/$APP_USER/backups/sebelum-restore-$(date +%Y%m%d-%H%M%S).sql.gz"
pg_dump -h 127.0.0.1 -U "$DB_USER" "$DB_NAME" | gzip > "$BACKUP"
chown "$APP_USER:$APP_USER" "$BACKUP"
echo "    $BACKUP"

echo "==> 3/5 Mengosongkan database"
sudo -u postgres psql -q -v ON_ERROR_STOP=1 \
  -c "DROP DATABASE IF EXISTS $DB_NAME WITH (FORCE);" \
  -c "CREATE DATABASE $DB_NAME OWNER $DB_USER;"

echo "==> 4/5 Mengimpor $DUMP"
psql -h 127.0.0.1 -U "$DB_USER" -d "$DB_NAME" -q -v ON_ERROR_STOP=1 -f "$DUMP" >/dev/null
psql -h 127.0.0.1 -U "$DB_USER" -d "$DB_NAME" -At \
  -c "select '    migrasi      : ' || count(*) from drizzle.__drizzle_migrations" \
  -c "select '    turnamen     : ' || count(*) from tournaments" \
  -c "select '    pemain       : ' || count(*) from players" \
  -c "select '    pertandingan : ' || count(*) from matches" \
  -c "select '    perubahan terakhir di audit log: ' || coalesce(max(occurred_at)::text, '-') from audit_log"

if [[ $HAS_APP -eq 0 ]]; then
  echo "Database terisi. Aplikasinya belum dipasang: lanjutkan dengan npm run deploy:vps. SELESAI."
  exit 0
fi

echo "==> 5/5 Menyalakan API"
as_app pm2 start tournament-api >/dev/null
for _ in $(seq 1 15); do
  if curl -fsS http://127.0.0.1:3002/health >/dev/null 2>&1; then echo "API sehat. SELESAI."; exit 0; fi
  sleep 2
done
echo "API belum sehat. Lihat: sudo -u $APP_USER -H pm2 logs tournament-api --lines 50"
exit 1
