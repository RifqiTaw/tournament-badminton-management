#!/usr/bin/env bash
# Memasang versi baru aplikasi dari ~/upload/tournament-api.zip dan ~/upload/tournament-web.zip.
# Jalankan sebagai user 'tournament':   bash ~/ops/update-app.sh
# Versi lama disimpan di ~/app/*.old, jadi bisa dikembalikan kalau ada masalah (lihat panduan).
set -euo pipefail

APP="$HOME/app"
UP="$HOME/upload"
for name in api web; do
  zip="$UP/tournament-$name.zip"
  [[ -f "$zip" ]] || { echo "Tidak ada $zip. Upload dulu dari komputer Anda."; exit 1; }
done

for name in api web; do
  echo "==> Memasang $name"
  rm -rf "$APP/$name.new"
  mkdir -p "$APP/$name.new"
  unzip -q "$UP/tournament-$name.zip" -d "$APP/$name.new"
  (cd "$APP/$name.new" && npm install --omit=dev --no-audit --no-fund --loglevel=error)
done

# Tukar folder baru dengan yang lama sedekat mungkin dengan restart.
for name in api web; do
  rm -rf "$APP/$name.old"
  [[ -d "$APP/$name" ]] && mv "$APP/$name" "$APP/$name.old"
  mv "$APP/$name.new" "$APP/$name"
done

echo "==> Menjalankan ulang"
pm2 startOrReload "$HOME/ops/ecosystem.config.cjs" --update-env
pm2 save
sleep 3
pm2 status
curl -fsS http://127.0.0.1:3002/health && echo && echo "API sehat."
