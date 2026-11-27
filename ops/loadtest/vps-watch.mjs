/**
 * Pemantau server VPS untuk uji beban (pengganti Entry Processes di shared hosting).
 *
 * Membuka SATU sambungan SSH yang menjalankan vps-watch.sh di server dan terus menerima:
 * CPU seluruh server (%), beban 1 menit, memori tersedia (MB), CPU proses API dan web (% dari
 * satu core: 100 berarti satu core penuh, batas nyata API karena Node memakai satu core).
 * Dipakai oleh gameday.mjs dan page-burst.mjs bila ada --vps 1.
 *
 * Alamat dan kunci sama dengan scripts/deploy-vps.mjs: VPS_HOST dan VPS_KEY.
 */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function startVpsWatch({ host = process.env.VPS_HOST ?? '103.127.132.161', key = process.env.VPS_KEY ?? join(homedir(), '.ssh', 'biznet_tournament'), onSample } = {}) {
  const child = spawn('ssh', ['-i', key, '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', `tournament@${host}`, 'bash -s'], { stdio: ['pipe', 'pipe', 'ignore'] });
  child.stdin.end(readFileSync(new URL('./vps-watch.sh', import.meta.url), 'utf8').replace(/\r\n/g, '\n'));
  const samples = [];
  let buffer = '';
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let at;
    while ((at = buffer.indexOf('\n')) >= 0) {
      const parts = buffer.slice(0, at).trim().split(' ');
      buffer = buffer.slice(at + 1);
      if (parts[0] !== 'S') continue;
      const sample = { cpu: Number(parts[1]), load: Number(parts[2]), memFreeMb: Number(parts[3]), apiCpu: Number(parts[4]), webCpu: Number(parts[5]) };
      samples.push(sample);
      onSample?.(sample);
    }
  });
  return { samples, stop: () => child.kill() };
}
