#!/usr/bin/env node
// Menarik salinan database produksi ke komputer ini, supaya data selamat walaupun VPS rusak total.
//   npm run backup:vps                       (manual, mis. sehari sebelum turnamen)
//   node scripts/backup-vps.mjs [--dir FOLDER] [--host IP] [--notify]
// Hanya membaca dari server (pg_dump lewat SSH). Bisa juga dijalankan berkala oleh tugas terjadwal Windows
// (scripts/pasang-backup-otomatis.ps1, opsional). Sengaja hanya memakai modul bawaan Node, karena
// pemasang menyalin file ini ke folder backup.
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';

const FILE_PATTERN = /^tournament-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})\.sql\.gz$/;
const HOUR = 3_600_000;
const KEEP_ALL_MS = 48 * HOUR;
const KEEP_DAILY_MS = 60 * 24 * HOUR;
const NOTIFY_AGAIN_MS = 6 * HOUR;

const DUMP_COMMAND = [
  'set -o pipefail',
  // Rilis aktif (Deployer) dulu; ~/app/api hanya ada sebelum deploy pertama dengan Deployer.
  'ENV_FILE="$HOME/app/current/api/.env"; [ -f "$ENV_FILE" ] || ENV_FILE="$HOME/app/api/.env"',
  'URL="$(grep -E "^DATABASE_URL=" "$ENV_FILE" | cut -d= -f2-)"',
  'pg_dump "$URL" --no-owner --no-privileges | gzip',
].join('; ');

const two = (value) => String(value).padStart(2, '0');

export function backupName(date) {
  return `tournament-${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}-${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}.sql.gz`;
}

/** Why a downloaded dump cannot be trusted, or null when it is complete. */
export function dumpProblem(compressed) {
  let text;
  try {
    text = gunzipSync(compressed).toString('utf8');
  } catch {
    return 'File backup rusak atau terpotong (gzip tidak bisa dibuka).';
  }
  if (!text.slice(-1000).includes('database dump complete')) return 'Dump tidak lengkap (tidak ada penutupnya).';
  if (!text.includes('__drizzle_migrations')) return 'Dump tidak memuat tabel migrasi, mungkin database kosong.';
  return null;
}

/**
 * Keeps every backup of the last two days, then one per day for two months. The newest is always kept,
 * however old, so a long outage never empties the folder.
 */
export function filesToDelete(names, now) {
  const backups = names
    .map((name) => {
      const match = FILE_PATTERN.exec(name);
      if (!match) return null;
      const [, year, month, day, hour, minute, second] = match;
      return { name, day: `${year}${month}${day}`, at: new Date(+year, +month - 1, +day, +hour, +minute, +second).getTime() };
    })
    .filter(Boolean)
    .sort((a, b) => b.at - a.at);
  const days = new Set();
  return backups
    .filter((backup, index) => {
      const firstOfDay = !days.has(backup.day);
      days.add(backup.day);
      const age = now.getTime() - backup.at;
      if (index === 0 || age <= KEEP_ALL_MS) return false;
      return age > KEEP_DAILY_MS || !firstOfDay;
    })
    .map((backup) => backup.name);
}

function downloadDump(host, key) {
  return new Promise((done, failed) => {
    const child = spawn(
      'ssh',
      ['-i', key, '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3', `tournament@${host}`, DUMP_COMMAND],
      { timeout: 5 * 60_000, windowsHide: true },
    );
    const chunks = [];
    let errors = '';
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.stderr.on('data', (chunk) => (errors += chunk));
    child.on('error', (error) => failed(new Error(`ssh tidak bisa dijalankan (${error.message}).`)));
    child.on('close', (code) => {
      if (code === 0) done(Buffer.concat(chunks));
      else failed(new Error(errors.trim().split('\n').at(-1) || `Server tidak menjawab (kode ${code ?? 'waktu habis'}).`));
    });
  });
}

function notify(message) {
  // The text travels in an environment variable so nothing in it is read as PowerShell.
  const script = [
    'Add-Type -AssemblyName System.Windows.Forms, System.Drawing',
    '$icon = New-Object System.Windows.Forms.NotifyIcon',
    '$icon.Icon = [System.Drawing.SystemIcons]::Warning',
    '$icon.Visible = $true',
    "$icon.ShowBalloonTip(15000, 'Backup turnamen gagal', $env:BACKUP_MESSAGE, 'Warning')",
    'Start-Sleep -Seconds 15',
    '$icon.Dispose()',
  ].join('; ');
  spawnSync('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', script], {
    env: { ...process.env, BACKUP_MESSAGE: message.slice(0, 200) },
    windowsHide: true,
  });
}

function readStatus(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

/** One backup run. `download` and `warn` are replaceable so the run can be checked without a server. */
export async function runBackup({ dir, download, warn = () => {}, now = new Date() }) {
  mkdirSync(dir, { recursive: true });
  const statusFile = join(dir, 'status.json');
  const status = readStatus(statusFile);
  const log = (line) => appendFileSync(join(dir, 'backup.log'), `${now.toLocaleString('sv-SE')} ${line}\n`);
  try {
    const dump = await download();
    const problem = dumpProblem(dump);
    if (problem) throw new Error(problem);
    const file = join(dir, backupName(now));
    writeFileSync(`${file}.part`, dump);
    renameSync(`${file}.part`, file);
    for (const old of filesToDelete(readdirSync(dir), now)) rmSync(join(dir, old));
    writeFileSync(statusFile, JSON.stringify({ lastSuccessAt: now.toISOString() }, null, 2));
    log(`berhasil: ${file} (${Math.round(dump.length / 1024)} KB)`);
    return { ok: true, file };
  } catch (error) {
    const last = status.lastSuccessAt ? new Date(status.lastSuccessAt).toLocaleString('id-ID') : 'belum pernah';
    const message = `${error.message} Backup berhasil terakhir: ${last}.`;
    const due = !status.notifiedAt || now.getTime() - Date.parse(status.notifiedAt) >= NOTIFY_AGAIN_MS;
    if (due) warn(message);
    writeFileSync(
      statusFile,
      JSON.stringify({ ...status, lastFailureAt: now.toISOString(), lastError: error.message, notifiedAt: due ? now.toISOString() : status.notifiedAt }, null, 2),
    );
    log(`GAGAL: ${error.message}`);
    return { ok: false, message };
  }
}

function option(name, fallback) {
  const at = process.argv.indexOf(name);
  return at > -1 && process.argv[at + 1] ? process.argv[at + 1] : fallback;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  // Tanpa --dir: folder "backup\tournament" di sebelah folder proyek (mis. D:\Rifqi\backup\tournament).
  const dir = option('--dir', fileURLToPath(new URL('../../backup/tournament', import.meta.url)));
  const host = option('--host', process.env.VPS_HOST ?? '103.127.132.161');
  const key = process.env.VPS_KEY ?? join(homedir(), '.ssh', 'biznet_tournament');
  const result = await runBackup({
    dir: resolve(dir),
    download: () => downloadDump(host, key),
    warn: process.argv.includes('--notify') ? notify : undefined,
  });
  if (result.ok) console.log(`Backup tersimpan: ${result.file}`);
  else {
    console.error(`GAGAL: ${result.message}`);
    process.exitCode = 1;
  }
}
