#!/bin/sh
# Pemantau situs turnamen. Dijalankan cron di hosting Domainesia (server lain, jadi tetap hidup saat VPS
# mati), tiap 5 menit. Diam kalau tidak ada perubahan; menulis pesan saat situs mati dan saat pulih.
# Cron cPanel otomatis mengirim tulisan itu ke "Cron Email". Cara pasang: docs/panduan/deploy-vps.md.

URLS="${SITE_URLS:-https://tournament.badminhub.my.id/ https://tournament.badminhub.my.id/health}"
STATE="${STATE_FILE:-$HOME/.cek-situs.status}"
FAILS_BEFORE_ALERT=2   # satu kegagalan sesaat tidak perlu email
REMIND_SECONDS=3600    # ingatkan lagi tiap jam selama masih mati

fails=0
since=0
alerted=0
if [ -f "$STATE" ]; then
  read -r fails since alerted < "$STATE"
fi

broken=""
for url in $URLS; do
  code=$(curl -s -o /dev/null -m 20 -w '%{http_code}' "$url")
  [ "$code" = "200" ] || broken="$broken
  $url -> $code"
done

now=$(date +%s)
if [ -z "$broken" ]; then
  if [ "$alerted" -gt 0 ]; then
    echo "PULIH: situs turnamen sudah bisa diakses lagi pada $(date '+%d-%m-%Y %H:%M')."
    echo "Lama gangguan: sekitar $(( (now - since) / 60 )) menit."
  fi
  echo "0 0 0" > "$STATE"
  exit 0
fi

fails=$((fails + 1))
[ "$since" -gt 0 ] || since=$now
if [ "$fails" -ge "$FAILS_BEFORE_ALERT" ] && [ $((now - alerted)) -ge "$REMIND_SECONDS" ]; then
  echo "MATI: situs turnamen tidak bisa diakses, sudah sekitar $(( (now - since) / 60 )) menit (dicek $(date '+%d-%m-%Y %H:%M'))."
  echo "Yang gagal (000 = tidak menjawab):$broken"
  echo
  echo "Langkah: docs/panduan/deploy-vps.md, bagian 'Kalau VPS bermasalah lama'."
  alerted=$now
fi
echo "$fails $since $alerted" > "$STATE"
