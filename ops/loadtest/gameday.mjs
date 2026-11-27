#!/usr/bin/env node
/**
 * Uji beban "hari H": meniru campuran yang sebenarnya terjadi saat turnamen.
 *
 *   - Penonton tanpa login yang polling skor live (seperti NEXT_PUBLIC_PUBLIC_LIVE=polling):
 *     tiap penonton meminta /tournaments/:slug/live setiap --poll detik. Jumlahnya dinaikkan
 *     bertahap (--viewers 50,100,200), tiap tahap --stage detik.
 *   - Sambungan realtime staf (HP wasit + monitor): --sockets N sambungan Socket.IO yang
 *     terus terbuka, masing-masing menahan 1 slot Entry Processes di shared hosting.
 *   - Perubahan skor: --miss 0.1 berarti 10% permintaan memakai alamat unik sehingga server
 *     harus membaca database (meniru cache yang dikosongkan oleh perubahan skor). 0 = semua
 *     dijawab dari cache, keadaan paling ringan dan paling tidak realistis saat ada yang main.
 *
 * Di VPS pakai --vps 1 (CPU, beban, memori lewat SSH; rem otomatis di --stop-api-cpu 90 dan --stop-mem 300).
 * Di shared hosting: bila CPANEL_HOST, CPANEL_USER dan CPANEL_PASS diisi, Entry Processes dibaca dari cPanel
 * tiap 5 detik. REM OTOMATIS: uji langsung dihentikan bila Entry Processes mencapai
 * --stop-ep (bawaan 16 dari 20) atau lebih dari --stop-errors (bawaan 5%) permintaan gagal
 * dalam satu tahap, supaya uji ini tidak menjatuhkan server.
 *
 * Contoh (PowerShell):
 *   $env:CPANEL_HOST="pisa.id.rapidplex.com"; $env:CPANEL_USER="..."; $env:CPANEL_PASS="..."
 *   node ops/loadtest/gameday.mjs --api https://api.tournament.badminhub.my.id --slug nama-turnamen --viewers 50,100,200 --stage 60 --sockets 5 --miss 0.1
 *
 * PAKAI HANYA PADA SERVER MILIK SENDIRI, di luar jam pertandingan sungguhan. Semua penonton
 * palsu berasal dari satu komputer (satu IP), jadi batas per IP (PUBLIC_RATE_LIMIT_PER_MINUTE)
 * bisa muncul sebagai 429 lebih cepat daripada penonton sungguhan yang datang dari banyak IP.
 */
import { io } from 'socket.io-client';

import { startVpsWatch } from './vps-watch.mjs';

const args = new Map();
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i].replace(/^--/, ''), process.argv[i + 1]);
const api = (args.get('api') ?? '').replace(/\/+$/, '');
const slug = args.get('slug') ?? '';
const stages = String(args.get('viewers') ?? '50,100').split(',').map(Number);
const stageSeconds = Number(args.get('stage') ?? 60);
const sockets = Number(args.get('sockets') ?? 0);
const pollSeconds = Number(args.get('poll') ?? 5);
const missRatio = Number(args.get('miss') ?? 0);
const stopEp = Number(args.get('stop-ep') ?? 16);
const stopErrors = Number(args.get('stop-errors') ?? 0.05);
const useVps = args.get('vps') === '1';
const stopApiCpu = Number(args.get('stop-api-cpu') ?? 90);
const stopMemMb = Number(args.get('stop-mem') ?? 300);
const origin = args.get('origin') ?? api.replace('://api.', '://');

if (!api || !slug || stages.some((n) => !Number.isInteger(n) || n < 1 || n > 1000) || !(stageSeconds >= 10) || !(pollSeconds >= 1) || !(missRatio >= 0 && missRatio <= 1)) {
  console.error('Pakai: node ops/loadtest/gameday.mjs --api https://api.situs --slug turnamen [--viewers 50,100,200] [--stage 60] [--sockets 5] [--poll 5] [--miss 0.1] [--stop-ep 16] [--stop-errors 0.05]');
  process.exit(1);
}

// ---------- cPanel Entry Processes (opsional)
const cpanel = { token: '', cookie: '' };
async function cpanelLogin() {
  const { CPANEL_HOST: host, CPANEL_USER: user, CPANEL_PASS: pass } = process.env;
  if (!host || !user || !pass) return false;
  const response = await fetch(`https://${host}:2083/login/?login_only=1`, { method: 'POST', body: new URLSearchParams({ user, pass }) });
  cpanel.cookie = (response.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ');
  cpanel.token = (await response.json()).security_token ?? '';
  if (!cpanel.token) throw new Error('Login cPanel gagal');
  return true;
}
async function entryProcesses() {
  const response = await fetch(`https://${process.env.CPANEL_HOST}:2083${cpanel.token}/execute/ResourceUsage/get_usages`, { headers: { cookie: cpanel.cookie } });
  const data = (await response.json()).data ?? [];
  const pick = (id) => data.find((item) => item.id === id);
  return { ep: Number(pick('lveep')?.usage ?? NaN), max: Number(pick('lveep')?.maximum ?? NaN), cpu: Number(pick('lvecpu')?.usage ?? NaN) };
}

// ---------- statistik per tahap
const newStats = () => ({ requests: 0, ok: 0, rate429: 0, paused: 0, server5xx: 0, otherStatus: 0, timeouts: 0, network: 0, hit: 0, miss: 0, stale: 0, latencies: [], ep: [], cpu: [], vps: [] });
let stats = newStats();
let stopReason = '';
let rateLimit = null;

async function poll() {
  const bust = Math.random() < missRatio ? `?_t=${Date.now()}${Math.random().toString(36).slice(2, 6)}` : '';
  const started = performance.now();
  stats.requests += 1;
  try {
    const response = await fetch(`${api}/api/v1/public/tournaments/${encodeURIComponent(slug)}/live${bust}`, {
      headers: { accept: 'application/json', origin },
      signal: AbortSignal.timeout(10_000),
    });
    await response.arrayBuffer();
    stats.latencies.push(performance.now() - started);
    rateLimit ??= response.headers.get('ratelimit-limit');
    const cache = response.headers.get('x-cache');
    if (cache === 'HIT') stats.hit += 1;
    else if (cache === 'STALE') stats.stale += 1;
    else if (cache === 'MISS') stats.miss += 1;
    if (response.status === 200) stats.ok += 1;
    else if (response.status === 429) stats.rate429 += 1;
    else if (response.status === 503 && response.headers.get('retry-after') === '60') stats.paused += 1;
    else if (response.status >= 500) stats.server5xx += 1;
    else stats.otherStatus += 1;
  } catch (error) {
    if (error?.name === 'TimeoutError') stats.timeouts += 1;
    else stats.network += 1;
  }
}

// ---------- penonton
const viewers = [];
let running = true;
function addViewer() {
  const viewer = { active: true, timer: undefined };
  const loop = async () => {
    if (!viewer.active || !running) return;
    await poll();
    // Seperti browser: jeda tetap plus sedikit acak, jadi penonton tidak serempak.
    viewer.timer = setTimeout(loop, pollSeconds * 1000 * (0.9 + Math.random() * 0.2));
  };
  viewer.timer = setTimeout(loop, Math.random() * pollSeconds * 1000);
  viewers.push(viewer);
}

// ---------- sambungan realtime staf
const staff = [];
function openSockets(count) {
  for (let i = 0; i < count; i += 1) {
    const socket = io(api, { path: '/socket.io', transports: ['polling'], auth: {}, extraHeaders: { origin } });
    staff.push(socket);
  }
}

const percentile = (values, p) => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function report(label, seconds) {
  const failed = stats.rate429 + stats.server5xx + stats.timeouts + stats.network + stats.otherStatus;
  const errorRate = stats.requests === 0 ? 0 : failed / stats.requests;
  const eps = stats.ep.filter(Number.isFinite);
  console.log(
    [
      label.padEnd(20),
      `${(stats.requests / seconds).toFixed(1).padStart(5)} req/dtk`,
      `p50 ${Math.round(percentile(stats.latencies, 50)).toString().padStart(4)}ms`,
      `p95 ${Math.round(percentile(stats.latencies, 95)).toString().padStart(5)}ms`,
      `cache H/S/M ${stats.hit}/${stats.stale}/${stats.miss}`,
      `gagal ${(errorRate * 100).toFixed(1)}% (429:${stats.rate429} 5xx:${stats.server5xx} timeout:${stats.timeouts} jaringan:${stats.network})`,
      stats.paused ? `dihentikan-panitia:${stats.paused}` : '',
      stats.vps.length ? `server CPU maks ${Math.max(...stats.vps.map((v) => v.cpu))}% (API ${Math.max(...stats.vps.map((v) => v.apiCpu))}%/core, web ${Math.max(...stats.vps.map((v) => v.webCpu))}%/core) beban ${Math.max(...stats.vps.map((v) => v.load)).toFixed(1)} memori sisa ${Math.min(...stats.vps.map((v) => v.memFreeMb))}MB` : '',
      eps.length ? `EP maks ${Math.max(...eps)} rata ${(eps.reduce((a, b) => a + b, 0) / eps.length).toFixed(1)}` : '',
    ].filter(Boolean).join(' | '),
  );
  return errorRate;
}

async function main() {
  const withCpanel = await cpanelLogin();
  console.log(`Uji ${api} turnamen "${slug}": tahap ${stages.join(' → ')} penonton, ${stageSeconds} dtk per tahap, polling tiap ${pollSeconds} dtk, ${Math.round(missRatio * 100)}% baca database, ${sockets} sambungan staf.`);
  console.log(withCpanel ? `Entry Processes dipantau; rem otomatis di ${stopEp}.` : 'Entry Processes TIDAK dipantau (CPANEL_HOST/USER/PASS kosong).');

  const check = await fetch(`${api}/api/v1/public/tournaments/${encodeURIComponent(slug)}/live`, { headers: { origin } });
  if (check.status === 404) {
    console.error(`Turnamen "${slug}" tidak ditemukan atau belum dipublikasikan.`);
    process.exit(1);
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
    console.log(`Server VPS dipantau; rem otomatis bila CPU API ≥${stopApiCpu}% dua kali berturut-turut atau memori < ${stopMemMb}MB.`);
  }
  let sampler;
  if (withCpanel) {
    const base = await entryProcesses();
    console.log(`Sebelum uji: Entry Processes ${base.ep}/${base.max}.`);
    sampler = setInterval(async () => {
      try {
        const usage = await entryProcesses();
        stats.ep.push(usage.ep);
        stats.cpu.push(usage.cpu);
        if (usage.ep >= stopEp && !stopReason) stopReason = `Entry Processes mencapai ${usage.ep}/${usage.max}`;
      } catch {
        // Satu sampel gagal tidak menghentikan uji.
      }
    }, 5_000);
  }

  if (sockets > 0) {
    openSockets(sockets);
    await sleep(3_000);
    console.log(`${staff.filter((socket) => socket.connected).length}/${sockets} sambungan staf terbuka.`);
  }

  for (const target of stages) {
    stats = newStats();
    while (viewers.length < target) addViewer();
    const started = Date.now();
    while (Date.now() - started < stageSeconds * 1000 && !stopReason) {
      await sleep(1_000);
      const failed = stats.rate429 + stats.server5xx + stats.timeouts + stats.network;
      if (stats.requests >= 50 && failed / stats.requests > stopErrors) stopReason = `lebih dari ${Math.round(stopErrors * 100)}% permintaan gagal`;
    }
    report(`${target} penonton`, (Date.now() - started) / 1000);
    if (rateLimit && (target * 60) / pollSeconds > Number(rateLimit) * 0.8) {
      console.log(`  Catatan: ${target} penonton dari 1 IP ≈ ${Math.round((target * 60) / pollSeconds)} permintaan/menit, dekat batas per IP ${rateLimit}/menit.`);
    }
    if (stopReason) break;
  }

  running = false;
  for (const viewer of viewers) clearTimeout(viewer.timer);
  for (const socket of staff) socket.disconnect();
  clearInterval(sampler);
  watch?.stop();
  console.log(stopReason ? `DIHENTIKAN OTOMATIS: ${stopReason}. Server sudah dibebaskan.` : 'Selesai tanpa rem otomatis.');
  if (withCpanel) {
    await sleep(8_000);
    const after = await entryProcesses().catch(() => null);
    if (after) console.log(`Sesudah uji: Entry Processes ${after.ep}/${after.max}.`);
  }
  process.exit(0);
}

main().catch((error) => {
  console.error('Uji gagal:', error.message);
  process.exit(1);
});
