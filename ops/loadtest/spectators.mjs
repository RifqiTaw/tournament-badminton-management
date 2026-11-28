#!/usr/bin/env node
/**
 * Uji beban: meniru banyak penonton yang membuka halaman skor langsung.
 *
 * Tiap penonton palsu melakukan yang dilakukan browser sungguhan:
 *   1. membuka koneksi realtime (Socket.IO) dan masuk ke ruang turnamen,
 *   2. memuat data turnamen dan pertandingan yang sedang berlangsung,
 *   3. menyegarkan pertandingan yang sedang main tiap 20 detik, dan
 *   4. menyegarkan lagi tiap kali server memberi tahu ada perubahan skor.
 *
 * Contoh:
 *   node ops/loadtest/spectators.mjs --url https://tournament.badminhub.my.id --slug internal-bedahulu --viewers 200 --seconds 90
 *
 * PAKAI HANYA PADA SERVER MILIK SENDIRI, dan di luar jam pertandingan sungguhan. Semua
 * penonton palsu berasal dari satu komputer, jadi batas permintaan per alamat IP di server
 * akan terlihat sebagai jawaban 429 (itu sendiri informasi berguna: lihat PUBLIC_RATE_LIMIT_PER_MINUTE).
 */
import { io } from 'socket.io-client';

import { startVpsWatch } from './vps-watch.mjs';

const args = new Map();
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i].replace(/^--/, ''), process.argv[i + 1]);
const base = (args.get('url') ?? '').replace(/\/+$/, '');
const slug = args.get('slug');
const viewers = Number(args.get('viewers') ?? 100);
const seconds = Number(args.get('seconds') ?? 60);
const rampSeconds = Number(args.get('ramp') ?? 10);
const POLL_MS = 20_000;
const useVps = args.get('vps') === '1';
const stopApiCpu = Number(args.get('stop-api-cpu') ?? 90);
const stopMemMb = Number(args.get('stop-mem') ?? 300);
const stopErrors = Number(args.get('stop-errors') ?? 0.05);

if (!base || !Number.isInteger(viewers) || viewers < 1 || !(seconds >= 5)) {
  console.error('Pakai: node ops/loadtest/spectators.mjs --url https://alamat-situs [--slug nama-turnamen] [--viewers 100] [--seconds 60] [--ramp 10]');
  process.exit(1);
}
if (viewers > 1000) {
  console.error('Maksimal 1000 penonton palsu dari satu komputer.');
  process.exit(1);
}

const stats = {
  requests: 0,
  statuses: new Map(),
  failures: 0,
  cacheHit: 0,
  cacheMiss: 0,
  latencies: [],
  connected: 0,
  connectErrors: 0,
  websocket: 0,
  polling: 0,
  events: 0,
  attempts: 0,
  vps: [],
};
let stopReason = '';

async function get(path) {
  const started = performance.now();
  stats.requests += 1;
  try {
    const response = await fetch(`${base}${path}`, { headers: { accept: 'application/json' } });
    stats.latencies.push(performance.now() - started);
    stats.statuses.set(response.status, (stats.statuses.get(response.status) ?? 0) + 1);
    const cache = response.headers.get('x-cache');
    if (cache === 'HIT') stats.cacheHit += 1;
    if (cache === 'MISS') stats.cacheMiss += 1;
    return response.ok ? await response.json() : null;
  } catch {
    stats.failures += 1;
    return null;
  }
}

const tournament = slug ? (await get(`/api/v1/public/tournaments/${slug}`))?.data : null;
if (slug && !tournament) {
  console.error(`Turnamen "${slug}" tidak ditemukan atau belum dipublikasikan di ${base}.`);
  process.exit(1);
}
console.log(`Menguji ${base} dengan ${viewers} penonton palsu selama ${seconds} detik${tournament ? ` (turnamen: ${tournament.name})` : ' (tanpa turnamen: hanya daftar turnamen)'}.`);

const sockets = [];
const timers = [];
const deadline = Date.now() + seconds * 1000;

function startViewer() {
  stats.attempts += 1;
  const socket = io(base, { path: '/socket.io', reconnection: false, timeout: 10_000, auth: {} });
  sockets.push(socket);
  let liveIds = [];

  const refreshLive = async () => {
    if (!tournament) {
      await get('/api/v1/public/tournaments');
      return;
    }
    const live = await get(`/api/v1/public/tournaments/${slug}/live`);
    liveIds = (live?.data ?? []).map((match) => match.id).slice(0, 4);
  };
  const refreshMatches = () => Promise.all(liveIds.map((id) => get(`/api/v1/public/matches/${id}`)));

  socket.on('connect', () => {
    stats.connected += 1;
    if (socket.io.engine.transport.name === 'websocket') stats.websocket += 1;
    else {
      stats.polling += 1;
      socket.io.engine.once('upgrade', (transport) => {
        if (transport.name === 'websocket') { stats.polling -= 1; stats.websocket += 1; }
      });
    }
    if (tournament) socket.emit('room:subscribe', { scope: 'TOURNAMENT', id: tournament.id }, () => undefined);
  });
  socket.on('connect_error', () => { stats.connectErrors += 1; });
  socket.on('resource:changed', (event) => {
    stats.events += 1;
    if (event?.type === 'match.changed') void get(`/api/v1/public/matches/${event.matchId}`);
  });

  void refreshLive().then(refreshMatches);
  timers.push(setInterval(() => void refreshLive().then(refreshMatches), POLL_MS + Math.random() * 2000));
}

for (let i = 0; i < viewers; i += 1) {
  timers.push(setTimeout(startViewer, (i / viewers) * rampSeconds * 1000));
}

let watch;
if (useVps) {
  let hot = 0;
  watch = startVpsWatch({
    onSample: (sample) => {
      stats.vps.push(sample);
      // Satu core API penuh dua kali berturut-turut = jenuh; memori hampir habis = bahaya.
      hot = sample.apiCpu >= stopApiCpu ? hot + 1 : 0;
      if (hot >= 2 && !stopReason) stopReason = `CPU proses API ${sample.apiCpu}% dari satu core`;
      if (sample.memFreeMb < stopMemMb && !stopReason) stopReason = `memori server tinggal ${sample.memFreeMb}MB`;
    },
  });
  console.log(`Server VPS dipantau; rem otomatis bila CPU API ≥${stopApiCpu}% dua kali berturut-turut, memori < ${stopMemMb}MB, atau > ${Math.round(stopErrors * 100)}% sambungan/permintaan gagal.`);
}

const ticker = setInterval(() => {
  const failed = stats.failures + stats.connectErrors + (stats.statuses.get(429) ?? 0) + [...stats.statuses].filter(([status]) => status >= 500).reduce((sum, [, count]) => sum + count, 0);
  if (stats.attempts + stats.requests >= 60 && failed / (stats.attempts + stats.requests) > stopErrors && !stopReason) stopReason = `lebih dari ${Math.round(stopErrors * 100)}% sambungan/permintaan gagal`;
  const left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
  process.stdout.write(`\r  sisa ${String(left).padStart(3)} dtk · tersambung ${stats.connected}/${viewers} · permintaan ${stats.requests} · gagal ${stats.failures}   `);
}, 1000);

while (Date.now() < deadline && !stopReason) await new Promise((resolve) => setTimeout(resolve, 500));
watch?.stop();
clearInterval(ticker);
for (const timer of timers) { clearTimeout(timer); clearInterval(timer); }
for (const socket of sockets) socket.close();

const sorted = [...stats.latencies].sort((a, b) => a - b);
const pct = (p) => (sorted.length === 0 ? 0 : sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]);
const statuses = [...stats.statuses].sort().map(([status, count]) => `${status}: ${count}`).join(', ') || '-';

console.log(`\n
===== HASIL =====
Penonton palsu        : ${viewers}
Koneksi realtime      : ${stats.connected} tersambung, ${stats.connectErrors} gagal
  lewat WebSocket     : ${stats.websocket}
  lewat HTTP polling  : ${stats.polling}   (kalau hampir semua di sini, WebSocket belum jalan)
Event skor diterima   : ${stats.events}
Permintaan HTTP       : ${stats.requests} (${(stats.requests / seconds).toFixed(1)}/detik)
  status              : ${statuses}
  gagal tersambung    : ${stats.failures}
  dijawab dari cache  : ${stats.cacheHit} dari ${stats.cacheHit + stats.cacheMiss} yang berlabel
${stats.vps.length ? `Server VPS            : CPU maks ${Math.max(...stats.vps.map((v) => v.cpu))}% · API ${Math.max(...stats.vps.map((v) => v.apiCpu))}%/core · web ${Math.max(...stats.vps.map((v) => v.webCpu))}%/core · beban ${Math.max(...stats.vps.map((v) => v.load)).toFixed(1)} · memori sisa ${Math.min(...stats.vps.map((v) => v.memFreeMb))}MB
` : ''}Waktu jawab (ms)      : median ${pct(50).toFixed(0)} · p95 ${pct(95).toFixed(0)} · p99 ${pct(99).toFixed(0)}

Kesimpulan:`);
const problems = [];
if (stats.statuses.get(429)) problems.push(`${stats.statuses.get(429)} permintaan ditolak 429 (batas permintaan per IP terlampaui; naikkan PUBLIC_RATE_LIMIT_PER_MINUTE atau ini efek semua penonton palsu berasal dari satu IP).`);
if (stats.failures > 0) problems.push(`${stats.failures} permintaan gagal tersambung.`);
if ([...stats.statuses.keys()].some((s) => s >= 500)) problems.push('Ada jawaban error server (5xx).');
if (stats.connected < viewers * 0.95) problems.push(`Hanya ${stats.connected} dari ${viewers} koneksi realtime berhasil.`);
if (pct(95) > 1500) problems.push(`Waktu jawab p95 ${pct(95).toFixed(0)} ms terlalu lambat (target di bawah 1500 ms).`);
if (stopReason) problems.unshift(`DIHENTIKAN OTOMATIS: ${stopReason}. Semua sambungan sudah ditutup.`);
console.log(problems.length === 0 ? '  ✅ Tidak ada masalah terdeteksi pada beban ini.' : problems.map((p) => `  ⚠️  ${p}`).join('\n'));
process.exit(0);
