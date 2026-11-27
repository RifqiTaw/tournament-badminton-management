#!/usr/bin/env node
// Deploy ke VPS produksi dengan satu perintah:   npm run deploy:vps
// Cek kesiapan saja (tanpa build dan tanpa mengubah server):   npm run deploy:vps -- --check
//
// Urutannya: build paket dari .env.vps -> kirim ke VPS -> pasang (ops/vps/update-app.sh) -> cek situs.
// Alamat dan kunci bisa diganti lewat VPS_HOST dan VPS_KEY. Lihat docs/panduan/deploy-vps.md.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const HOST = process.env.VPS_HOST ?? '103.127.132.161';
const KEY = process.env.VPS_KEY ?? join(homedir(), '.ssh', 'biznet_tournament');
const SITE = 'https://tournament.badminhub.my.id';
const TARGET = `tournament@${HOST}`;
const SSH_OPTS = ['-i', KEY, '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20'];
const checkOnly = process.argv.includes('--check');

function step(title) {
  console.log(`\n==> ${title}`);
}

function fail(message) {
  console.error(`\nGAGAL: ${message}`);
  process.exit(1);
}

function run(command, args, { shell = false } = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', shell });
  if (result.error) fail(`${command} tidak bisa dijalankan (${result.error.message}).`);
  if (result.status !== 0) fail(`${command} berhenti dengan kode ${result.status}.`);
}

step('Memeriksa kesiapan');
if (!existsSync('.env.vps')) fail('File .env.vps tidak ada di folder proyek.');
if (readFileSync('.env.vps', 'utf8').includes('GANTI_PASSWORD_DB')) {
  fail('.env.vps masih berisi GANTI_PASSWORD_DB. Isi password database dulu (panduan Langkah 4).');
}
if (!existsSync(KEY)) fail(`Kunci SSH tidak ditemukan: ${KEY}`);
run('ssh', [...SSH_OPTS, TARGET, 'pm2 jlist >/dev/null && test -x ~/ops/update-app.sh -o -f ~/ops/update-app.sh']);
console.log(`Siap: .env.vps terisi, kunci SSH ada, VPS ${HOST} bisa dimasuki.`);
if (checkOnly) {
  console.log('\nMode --check: tidak ada yang dibuat atau dikirim.');
  process.exit(0);
}

step('1/4 Membuat paket (npm run deploy:build)');
run('npm', ['run', 'deploy:build', '--', '--env', '.env.vps', '--out', 'deploy-vps'], { shell: true });

step('2/4 Mengirim paket ke VPS');
run('scp', [...SSH_OPTS, 'deploy-vps/tournament-api.zip', 'deploy-vps/tournament-web.zip', `${TARGET}:~/upload/`]);

step('3/4 Memasang di VPS');
run('ssh', [...SSH_OPTS, TARGET, 'bash ~/ops/update-app.sh']);

step('4/4 Memeriksa situs');
const response = await fetch(`${SITE}/health`).catch((error) => fail(`${SITE} tidak bisa dihubungi (${error.message}).`));
if (!response.ok) fail(`${SITE}/health menjawab ${response.status}.`);
console.log(`${SITE} sehat.\n\nDEPLOY SELESAI.`);
