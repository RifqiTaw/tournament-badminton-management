#!/usr/bin/env bash
# Menyiapkan VPS Ubuntu 22.04/24.04 yang masih kosong: Node.js, PostgreSQL, nginx, pm2, firewall.
# Jalankan SEKALI sebagai root:   sudo bash setup-server.sh
# Aman dijalankan ulang (tidak menimpa database atau user yang sudah ada).
set -euo pipefail

if [[ $EUID -ne 0 ]]; then echo "Jalankan sebagai root: sudo bash setup-server.sh"; exit 1; fi
APP_USER=tournament
DB_NAME=tournament
DB_USER=tournament_app
PASSWORD_FILE=/root/tournament-db-password.txt

echo "==> 1/7 Memperbarui sistem"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get upgrade -y
apt-get install -y curl ca-certificates gnupg ufw nginx postgresql postgresql-contrib certbot python3-certbot-nginx unzip

echo "==> 2/7 Memasang Node.js 22"
if ! command -v node >/dev/null || [[ "$(node -v | cut -d. -f1 | tr -d v)" -lt 20 ]]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
npm install -g pm2

echo "==> 3/7 Membuat user aplikasi '$APP_USER'"
if ! id "$APP_USER" >/dev/null 2>&1; then
  adduser --disabled-password --gecos "" "$APP_USER"
fi
mkdir -p /home/$APP_USER/upload /home/$APP_USER/app /home/$APP_USER/backups
# User aplikasi memakai kunci SSH yang sama dengan yang dipakai untuk masuk: kunci root, atau kunci
# user yang menjalankan skrip ini lewat sudo (mis. penyedia VPS yang tidak memberi login root).
# Kunci user yang menjalankan sudo didahulukan: sebagian penyedia memasang kunci root dengan perintah
# paksa ("Please login as ...") yang akan ikut memblokir user aplikasi bila disalin.
KEY_SRC=""
if [[ -n "${SUDO_USER:-}" && -f "/home/$SUDO_USER/.ssh/authorized_keys" ]]; then
  KEY_SRC="/home/$SUDO_USER/.ssh/authorized_keys"
elif [[ -f /root/.ssh/authorized_keys ]]; then
  KEY_SRC=/root/.ssh/authorized_keys
fi
if [[ -n "$KEY_SRC" ]]; then
  mkdir -p /home/$APP_USER/.ssh
  cp -f "$KEY_SRC" /home/$APP_USER/.ssh/authorized_keys
  chmod 700 /home/$APP_USER/.ssh && chmod 600 /home/$APP_USER/.ssh/authorized_keys
fi
# Skrip dan konfigurasi pendamping (pm2, backup, update) ikut disalin ke ~/ops milik user aplikasi.
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
mkdir -p /home/$APP_USER/ops
cp -f "$HERE"/*.sh "$HERE"/*.cjs "$HERE"/*.conf /home/$APP_USER/ops/ 2>/dev/null || true
chmod +x /home/$APP_USER/ops/*.sh 2>/dev/null || true
chown -R $APP_USER:$APP_USER /home/$APP_USER

echo "==> 4/7 Menyiapkan database PostgreSQL (hanya bisa diakses dari server ini)"
systemctl enable --now postgresql
if [[ ! -f $PASSWORD_FILE ]]; then
  openssl rand -hex 20 > $PASSWORD_FILE
  chmod 600 $PASSWORD_FILE
fi
DB_PASSWORD="$(cat $PASSWORD_FILE)"
if ! sudo -u postgres psql -tAc "SELECT 1 FROM pg_roles WHERE rolname='$DB_USER'" | grep -q 1; then
  sudo -u postgres psql -c "CREATE ROLE $DB_USER LOGIN PASSWORD '$DB_PASSWORD'"
fi
if ! sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='$DB_NAME'" | grep -q 1; then
  sudo -u postgres psql -c "CREATE DATABASE $DB_NAME OWNER $DB_USER"
fi

echo "==> 5/7 Memberi VPS memori cadangan (swap 2 GB) kalau belum ada"
if [[ -z "$(swapon --show --noheadings)" ]]; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  grep -q '/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

echo "==> 6/7 Firewall: hanya SSH, HTTP, HTTPS"
ufw allow OpenSSH
ufw allow 'Nginx Full'
ufw --force enable

echo "==> 7/7 pm2 otomatis hidup setelah VPS restart"
env PATH=$PATH:/usr/bin pm2 startup systemd -u $APP_USER --hp /home/$APP_USER >/dev/null
systemctl enable nginx
# Backup harian database jam 02.00, simpan 14 hari terakhir.
cat > /etc/cron.d/tournament-backup <<CRON
0 2 * * * $APP_USER /home/$APP_USER/ops/backup-database.sh >> /home/$APP_USER/backups/backup.log 2>&1
CRON

cat <<DONE

==================== SELESAI ====================
Password database aplikasi ada di: $PASSWORD_FILE
Tampilkan dengan:  cat $PASSWORD_FILE

DATABASE_URL untuk .env.vps:
  postgresql://$DB_USER:<isi file di atas>@127.0.0.1:5432/$DB_NAME

Berikutnya: atur password untuk user '$APP_USER' (kalau tidak memakai kunci SSH):
  passwd $APP_USER
Lalu ikuti docs/panduan/deploy-vps.md dari langkah "Pindahkan database".
=================================================
DONE
