#!/usr/bin/env node
// Deploy ke VPS produksi sekarang lewat GitHub Actions (workflow "Deploy"), bukan lagi dari komputer ini:
// yang naik hanya kode yang sudah di-commit dan lolos tes, bukan isi folder kerja.
//
//   npm run deploy:vps            tampilkan cara deploy dan tautan ke tombolnya
//   npm run deploy:vps -- --check periksa VPS bisa dimasuki dan rilisnya (hanya membaca)
//
// Cara kerja dan pemasangan: docs/panduan/deploy-github-actions.md
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const HOST = process.env.VPS_HOST ?? '103.127.132.161';
const KEY = process.env.VPS_KEY ?? join(homedir(), '.ssh', 'biznet_tournament');
const REPO = 'https://github.com/RifqiTaw/tournament-badminton-management';

if (!process.argv.includes('--check')) {
  console.log(`Deploy ke VPS sekarang lewat GitHub Actions:

  1. Pastikan perubahan sudah di-commit dan di-push ke branch main.
  2. Buka ${REPO}/actions/workflows/deploy.yml
  3. Klik "Run workflow" (branch main), lalu "Run workflow" lagi.
     Centang "Latihan" untuk mencoba tanpa menyentuh aplikasi yang sedang jalan.

Kembali ke versi sebelumnya: ${REPO}/actions/workflows/rollback.yml

Cek kesiapan server saja (hanya membaca):  npm run deploy:vps -- --check`);
  process.exit(0);
}

if (!existsSync(KEY)) {
  console.error(`GAGAL: Kunci SSH tidak ditemukan: ${KEY}`);
  process.exit(1);
}
// Dibaca di server: rilis yang aktif, daftar rilis, dan status pm2.
const remote = [
  'cd ~/app',
  'echo "Rilis aktif : $(readlink current || echo \'(belum ada: deploy pertama dengan Deployer belum dilakukan)\')"',
  'echo "REVISION     : $(cat current/REVISION 2>/dev/null || echo -)"',
  'echo "Daftar rilis : $(ls -1 releases 2>/dev/null | tr \'\\n\' \' \')"',
  'pm2 status',
].join('; ');
const result = spawnSync(
  'ssh',
  ['-i', KEY, '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', `tournament@${HOST}`, remote],
  { stdio: 'inherit' },
);
if (result.error || result.status !== 0) {
  console.error(`\nGAGAL: VPS ${HOST} tidak bisa diperiksa (${result.error?.message ?? `kode ${result.status}`}).`);
  process.exit(1);
}
console.log(`\nSiap: VPS ${HOST} bisa dimasuki.`);
