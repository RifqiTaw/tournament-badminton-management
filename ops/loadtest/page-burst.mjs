#!/usr/bin/env node
/**
 * Uji "serbuan buka halaman": banyak orang membuka halaman turnamen dalam beberapa detik
 * (misalnya setelah QR dibagikan). Lain dari polling skor: tiap pembukaan halaman dirender
 * oleh server web (Next.js) dan membaca data segar, lalu browser mengunduh file JS/CSS dan
 * meminta skor live pertama kali.
 *
 * Tiap "pengunjung" palsu melakukan yang dilakukan browser yang baru pertama kali datang:
 *   1. membuka HTML halaman (--path, bawaan /tournaments/<slug>),
 *   2. mengunduh semua file /_next/ yang disebut HTML itu (6 sekaligus, seperti browser),
 *   3. meminta daftar skor live dari API sekali (bila --api diisi).
 *
 * Gelombang: --bursts 25,50,100 berarti tiga gelombang; tiap gelombang berisi sekian
 * pengunjung yang datang acak dalam --window detik, lalu jeda --pause detik.
 *
 * Bila CPANEL_HOST, CPANEL_USER dan CPANEL_PASS diisi, Entry Processes dibaca tiap 3 detik.
 * REM OTOMATIS: semua permintaan dibatalkan dan uji berhenti bila Entry Processes mencapai
 * --stop-ep (bawaan 16 dari 20) atau lebih dari --stop-errors (bawaan 5%) halaman gagal.
 *
 * Contoh (PowerShell):
 *   $env:CPANEL_HOST="pisa.id.rapidplex.com"; $env:CPANEL_USER="..."; $env:CPANEL_PASS="..."
 *   node ops/loadtest/page-burst.mjs --web https://tournament.badminhub.my.id --api https://api.tournament.badminhub.my.id --slug nama-turnamen --bursts 25,50,100 --window 10
 *
 * PAKAI HANYA PADA SERVER MILIK SENDIRI, di luar jam pertandingan sungguhan.
 */

import { startVpsWatch } from './vps-watch.mjs';

const args = new Map();
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i].replace(/^--/, ''), process.argv[i + 1]);
const web = (args.get('web') ?? '').replace(/\/+$/, '');
const api = (args.get('api') ?? '').replace(/\/+$/, '');
const slug = args.get('slug') ?? '';
const path = args.get('path') ?? `/tournaments/${slug}`;
const bursts = String(args.get('bursts') ?? '25,50').split(',').map(Number);
const windowSeconds = Number(args.get('window') ?? 10);
const pauseSeconds = Number(args.get('pause') ?? 30);
const stopEp = Number(args.get('stop-ep') ?? 16);
const stopErrors = Number(args.get('stop-errors') ?? 0.05);
const useVps = args.get('vps') === '1';
const stopApiCpu = Number(args.get('stop-api-cpu') ?? 90);
const stopMemMb = Number(args.get('stop-mem') ?? 300);

if (!web || !slug || bursts.some((n) => !Number.isInteger(n) || n < 1 || n > 500) || !(windowSeconds >= 1)) {
  console.error('Pakai: node ops/loadtest/page-burst.mjs --web https://situs --slug turnamen [--api https://api.situs] [--path /tournaments/x] [--bursts 25,50,100] [--window 10] [--pause 30] [--stop-ep 16]');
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
  const ep = data.find((item) => item.id === 'lveep');
  return { ep: Number(ep?.usage ?? NaN), max: Number(ep?.maximum ?? NaN) };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const percentile = (values, p) => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
};

let stopReason = '';
let abort = new AbortController();
const newStats = () => ({ pages: 0, pageOk: 0, pageFail: 0, pageStatus: new Map(), nginx: new Map(), html: [], ready: [], assets: 0, assetFail: 0, assetTimes: [], live: 0, liveFail: 0, liveTimes: [], ep: [], vps: [], bytes: 0 });
let stats = newStats();

const count = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);

async function timed(url, timeoutMs) {
  const started = performance.now();
  const response = await fetch(url, { signal: AbortSignal.any([abort.signal, AbortSignal.timeout(timeoutMs)]), headers: { 'user-agent': 'Mozilla/5.0 (load test)' } });
  const body = await response.text();
  stats.bytes += body.length;
  return { response, body, ms: performance.now() - started };
}

async function visitor() {
  const started = performance.now();
  stats.pages += 1;
  let html = '';
  try {
    const page = await timed(`${web}${path}`, 30_000);
    stats.html.push(page.ms);
    count(stats.pageStatus, page.response.status);
    count(stats.nginx, page.response.headers.get('x-cache-status') ?? '-');
    if (page.response.status !== 200) {
      stats.pageFail += 1;
      return;
    }
    stats.pageOk += 1;
    html = page.body;
  } catch (error) {
    if (abort.signal.aborted) return;
    stats.pageFail += 1;
    count(stats.pageStatus, error?.name === 'TimeoutError' ? 'timeout' : 'jaringan');
    return;
  }

  // Like a first-time browser: every /_next/ file the page names, six at a time.
  const assets = [...new Set([...html.matchAll(/(?:src|href)="(\/_next\/[^"]+)"/g)].map((match) => match[1]))];
  let next = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (next < assets.length && !abort.signal.aborted) {
      const asset = assets[next++];
      stats.assets += 1;
      try {
        const result = await timed(`${web}${asset}`, 30_000);
        stats.assetTimes.push(result.ms);
        if (result.response.status !== 200) stats.assetFail += 1;
      } catch {
        if (!abort.signal.aborted) stats.assetFail += 1;
      }
    }
  }));

  if (api && !abort.signal.aborted) {
    stats.live += 1;
    try {
      const live = await timed(`${api}/api/v1/public/tournaments/${encodeURIComponent(slug)}/live`, 15_000);
      stats.liveTimes.push(live.ms);
      if (live.response.status !== 200) stats.liveFail += 1;
    } catch {
      if (!abort.signal.aborted) stats.liveFail += 1;
    }
  }
  if (!abort.signal.aborted) stats.ready.push(performance.now() - started);
}

function report(label) {
  const failRate = stats.pages === 0 ? 0 : stats.pageFail / stats.pages;
  const eps = stats.ep.filter(Number.isFinite);
  const statuses = [...stats.pageStatus].map(([key, value]) => `${key}:${value}`).join(' ');
  const nginx = [...stats.nginx].map(([key, value]) => `${key}:${value}`).join(' ');
  console.log(`${label}`);
  console.log(`  halaman   ${stats.pageOk}/${stats.pages} berhasil (${(failRate * 100).toFixed(1)}% gagal) | HTML p50 ${Math.round(percentile(stats.html, 50))}ms p95 ${Math.round(percentile(stats.html, 95))}ms maks ${Math.round(Math.max(0, ...stats.html))}ms | status ${statuses} | cache nginx ${nginx}`);
  console.log(`  file JS/CSS ${stats.assets} (${stats.assetFail} gagal) p95 ${Math.round(percentile(stats.assetTimes, 95))}ms | skor live pertama ${stats.live} (${stats.liveFail} gagal) p95 ${Math.round(percentile(stats.liveTimes, 95))}ms`);
  if (stats.vps.length) console.log(`  server CPU maks ${Math.max(...stats.vps.map((v) => v.cpu))}% | web ${Math.max(...stats.vps.map((v) => v.webCpu))}%/core | API ${Math.max(...stats.vps.map((v) => v.apiCpu))}%/core | beban ${Math.max(...stats.vps.map((v) => v.load)).toFixed(1)} | memori sisa ${Math.min(...stats.vps.map((v) => v.memFreeMb))}MB | diunduh ${(stats.bytes / 1048576).toFixed(0)}MB (${(stats.bytes / Math.max(1, stats.pages) / 1024).toFixed(0)} KB per pengunjung, belum dikompres)`);
  console.log(`  siap dipakai (HTML+file+skor) p50 ${Math.round(percentile(stats.ready, 50))}ms p95 ${Math.round(percentile(stats.ready, 95))}ms${eps.length ? ` | Entry Processes maks ${Math.max(...eps)}` : ''}`);
  return failRate;
}

async function main() {
  const withCpanel = await cpanelLogin();
  console.log(`Uji buka halaman ${web}${path}: gelombang ${bursts.join(' → ')} pengunjung, masing-masing dalam ${windowSeconds} dtk, jeda ${pauseSeconds} dtk.`);
  console.log(withCpanel ? `Entry Processes dipantau; rem otomatis di ${stopEp}.` : 'Entry Processes TIDAK dipantau (CPANEL_HOST/USER/PASS kosong).');

  let watch;
  if (useVps) {
    let hot = 0;
    watch = startVpsWatch({
      onSample: (sample) => {
        stats.vps.push(sample);
        // Proses web atau API memakai satu core penuh dua kali berturut-turut = jenuh.
        hot = Math.max(sample.apiCpu, sample.webCpu) >= stopApiCpu ? hot + 1 : 0;
        if (hot >= 4 && !stopReason) {
          stopReason = `CPU proses ${Math.max(sample.apiCpu, sample.webCpu)}% dari satu core terlalu lama`;
          abort.abort();
        }
        if (sample.memFreeMb < stopMemMb && !stopReason) {
          stopReason = `memori server tinggal ${sample.memFreeMb}MB`;
          abort.abort();
        }
      },
    });
    console.log('Server VPS dipantau (CPU, beban, memori).');
  }
  let sampler;
  if (withCpanel) {
    console.log(`Sebelum uji: Entry Processes ${(await entryProcesses()).ep}/20.`);
    sampler = setInterval(async () => {
      try {
        const usage = await entryProcesses();
        stats.ep.push(usage.ep);
        if (usage.ep >= stopEp && !stopReason) {
          stopReason = `Entry Processes mencapai ${usage.ep}/${usage.max}`;
          abort.abort();
        }
      } catch {
        // Satu sampel gagal tidak menghentikan uji.
      }
    }, 3_000);
  }

  for (const [index, size] of bursts.entries()) {
    stats = newStats();
    abort = new AbortController();
    const visits = [];
    for (let i = 0; i < size; i += 1) {
      visits.push(sleep(Math.random() * windowSeconds * 1000).then(() => (stopReason ? undefined : visitor())));
    }
    // Error brake while the wave runs.
    const watcher = setInterval(() => {
      if (stats.pages >= 10 && stats.pageFail / stats.pages > stopErrors && !stopReason) {
        stopReason = `lebih dari ${Math.round(stopErrors * 100)}% halaman gagal`;
        abort.abort();
      }
    }, 500);
    await Promise.all(visits);
    clearInterval(watcher);
    report(`Gelombang ${index + 1}: ${size} pengunjung dalam ${windowSeconds} dtk`);
    if (stopReason) break;
    if (index < bursts.length - 1) await sleep(pauseSeconds * 1000);
  }

  clearInterval(sampler);
  watch?.stop();
  console.log(stopReason ? `DIHENTIKAN OTOMATIS: ${stopReason}. Semua permintaan dibatalkan.` : 'Selesai tanpa rem otomatis.');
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
