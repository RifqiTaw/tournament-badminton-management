#!/usr/bin/env bash
# Backup database ke ~/backups/tournament-TANGGAL.sql.gz dan hapus yang lebih dari 14 hari.
# Dijalankan otomatis tiap jam 02.00 (cron dibuat oleh setup-server.sh). Manual:
#   bash ~/ops/backup-database.sh
set -euo pipefail

DIR="$HOME/backups"
mkdir -p "$DIR"
# Password diambil dari DATABASE_URL di .env aplikasi, jadi tidak ditulis di skrip ini.
# .env milik rilis yang aktif (Deployer). ~/app/api hanya ada sebelum deploy pertama dengan Deployer.
ENV_FILE="$HOME/app/current/api/.env"
[[ -f "$ENV_FILE" ]] || ENV_FILE="$HOME/app/api/.env"
URL="$(grep -E '^DATABASE_URL=' "$ENV_FILE" | cut -d= -f2-)"
FILE="$DIR/tournament-$(date +%Y%m%d-%H%M).sql.gz"
pg_dump "$URL" --no-owner --no-privileges | gzip > "$FILE"
find "$DIR" -name 'tournament-*.sql.gz' -mtime +14 -delete
echo "$(date '+%F %T') backup: $FILE ($(du -h "$FILE" | cut -f1))"
