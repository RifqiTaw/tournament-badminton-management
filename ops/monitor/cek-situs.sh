#!/bin/sh
# Pemantau situs turnamen. Dijalankan cron di hosting Domainesia (server lain, jadi tetap hidup saat VPS
# mati), tiap 5 menit. Diam kalau tidak ada perubahan; mengirim pesan saat situs mati dan saat pulih.
#
# Pesan dikirim ke Telegram kalau TELEGRAM_BOT_TOKEN dan TELEGRAM_CHAT_ID terisi (di file
# ~/.cek-situs.env, bukan di baris cron, supaya token tidak terlihat di daftar proses). Pesan juga
# selalu ditulis ke output, yang dikirim cron cPanel ke "Cron Email" sebagai cadangan.
#
#   sh cek-situs.sh --tes     kirim satu pesan percobaan lalu berhenti
# Cara pasang: docs/panduan/deploy-vps.md.

CONFIG="${CONFIG_FILE:-$HOME/.cek-situs.env}"
[ -f "$CONFIG" ] && . "$CONFIG"

URLS="${SITE_URLS:-https://tournament.badminhub.my.id/ https://tournament.badminhub.my.id/health}"
STATE="${STATE_FILE:-$HOME/.cek-situs.status}"
FAILS_BEFORE_ALERT=2   # satu kegagalan sesaat tidak perlu pesan
REMIND_SECONDS=3600    # ingatkan lagi tiap jam selama masih mati

# Menulis pesan ke output dan ke Telegram. Kalau Telegram gagal, itu ikut dicatat di output.
notify() {
  echo "$1"
  [ -n "$TELEGRAM_BOT_TOKEN" ] && [ -n "$TELEGRAM_CHAT_ID" ] || return 0
  # Isi file config yang disimpan di Windows membawa karakter akhir-baris (CR) dan kadang spasi: dibuang.
  token=$(printf '%s' "$TELEGRAM_BOT_TOKEN" | tr -d '\r\n \t"'"'")
  chat=$(printf '%s' "$TELEGRAM_CHAT_ID" | tr -d '\r\n \t"'"'")
  # -S memunculkan alasan kalau curl sendiri gagal (bukan Telegram yang menolak); 2>&1 menaruhnya di $reply.
  reply=$(printf 'url = "https://api.telegram.org/bot%s/sendMessage"\n' "$token" |
    curl -sS -m 20 -K - --data-urlencode "chat_id=$chat" --data-urlencode "text=$1" 2>&1)
  case "$reply" in
    *'"ok":true'*) ;;
    *) echo "(Telegram gagal: ${reply:-curl tidak memberi jawaban apa pun})" ;;
  esac
}

if [ "$1" = "--tes" ]; then
  if [ -z "$TELEGRAM_BOT_TOKEN" ] || [ -z "$TELEGRAM_CHAT_ID" ]; then
    echo "(Token atau chat ID kosong: file $CONFIG $([ -f "$CONFIG" ] && echo "ada tapi isinya belum benar" || echo "tidak ditemukan"))"
  fi
  notify "Tes pemantau situs turnamen: pesan ini sampai, berarti peringatan akan masuk ke sini ($(date '+%d-%m-%Y %H:%M'))."
  exit 0
fi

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
    notify "PULIH: situs turnamen sudah bisa diakses lagi pada $(date '+%d-%m-%Y %H:%M').
Lama gangguan: sekitar $(( (now - since) / 60 )) menit."
  fi
  echo "0 0 0" > "$STATE"
  exit 0
fi

fails=$((fails + 1))
[ "$since" -gt 0 ] || since=$now
if [ "$fails" -ge "$FAILS_BEFORE_ALERT" ] && [ $((now - alerted)) -ge "$REMIND_SECONDS" ]; then
  notify "MATI: situs turnamen tidak bisa diakses, sudah sekitar $(( (now - since) / 60 )) menit (dicek $(date '+%d-%m-%Y %H:%M')).
Yang gagal (000 = tidak menjawab):$broken

Langkah: docs/panduan/deploy-vps.md, bagian 'Kalau VPS bermasalah lama'."
  alerted=$now
fi
echo "$fails $since $alerted" > "$STATE"
