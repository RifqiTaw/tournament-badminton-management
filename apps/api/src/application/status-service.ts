import { readdir, readFile, stat, statfs } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type { ServerStatus, ServerStatusLevel } from '@tournament/contracts';
import { sql } from 'drizzle-orm';

import type { ViewerCounter } from '../realtime/viewers.js';
import { ApplicationError } from './errors.js';
import type { ApplicationContext, Principal } from './context.js';

const GIB = 1024 ** 3;

/** The nightly backup runs at 02:00 (ops/vps/setup-server.sh): a day plus slack is late, three days is lost. */
export const BACKUP_WARN_HOURS = 30;
export const BACKUP_CRITICAL_HOURS = 72;

type Readings = Omit<ServerStatus, 'level' | 'problems'>;

const rank: Record<ServerStatusLevel, number> = { OK: 0, WARN: 1, CRITICAL: 2 };

const gib = (bytes: number) => (bytes / GIB).toLocaleString('id-ID', { maximumFractionDigits: 1 });

/**
 * What is wrong, in words, and how bad the worst of it is. Pure: the thresholds live here so a
 * test can pin them. A part that could not be read is not a fault by itself, except the backup:
 * a server that cannot say when it was last backed up is one nobody has checked.
 */
export function judgeStatus(readings: Readings): Pick<ServerStatus, 'level' | 'problems'> {
  const found: { level: ServerStatusLevel; text: string }[] = [];
  const add = (level: ServerStatusLevel, text: string) => found.push({ level, text });

  if (!readings.database.ok) add('CRITICAL', 'Database tidak menjawab.');
  else if (readings.database.latencyMs !== null && readings.database.latencyMs > 500) {
    add('WARN', `Database lambat menjawab (${Math.round(readings.database.latencyMs)} ms).`);
  }

  const { diskTotalBytes, diskFreeBytes, memoryTotalBytes, memoryAvailableBytes, load1, cpuCount } = readings.server;
  if (diskTotalBytes !== null && diskFreeBytes !== null && diskTotalBytes > 0) {
    const free = diskFreeBytes / diskTotalBytes;
    if (free < 0.05) add('CRITICAL', `Disk hampir penuh: sisa ${gib(diskFreeBytes)} GB.`);
    else if (free < 0.15) add('WARN', `Disk mulai penuh: sisa ${gib(diskFreeBytes)} GB.`);
  }
  if (memoryTotalBytes > 0) {
    const available = memoryAvailableBytes / memoryTotalBytes;
    if (available < 0.07) add('CRITICAL', `Memori server hampir habis: sisa ${gib(memoryAvailableBytes)} GB.`);
    else if (available < 0.15) add('WARN', `Memori server menipis: sisa ${gib(memoryAvailableBytes)} GB.`);
  }
  if (load1 !== null) {
    const perCore = load1 / cpuCount;
    if (perCore > 3) add('CRITICAL', `Beban prosesor sangat tinggi (${load1.toFixed(1)} untuk ${cpuCount} inti).`);
    else if (perCore > 1.5) add('WARN', `Beban prosesor tinggi (${load1.toFixed(1)} untuk ${cpuCount} inti).`);
  }

  const { ageHours } = readings.backup;
  if (ageHours === null) add('WARN', 'Tidak ada backup database yang terbaca.');
  else if (ageHours > BACKUP_CRITICAL_HOURS) add('CRITICAL', `Backup database terakhir ${ageHours} jam lalu.`);
  else if (ageHours > BACKUP_WARN_HOURS) add('WARN', `Backup database terakhir ${ageHours} jam lalu.`);

  const level = found.reduce<ServerStatusLevel>((worst, item) => (rank[item.level] > rank[worst] ? item.level : worst), 'OK');
  return { level, problems: found.sort((a, b) => rank[b.level] - rank[a.level]).map((item) => item.text) };
}

/** Memory a new process could still get: MemAvailable where the kernel reports it, else free memory. */
async function availableMemory(): Promise<number> {
  try {
    const meminfo = await readFile('/proc/meminfo', 'utf8');
    const match = /^MemAvailable:\s+(\d+) kB/m.exec(meminfo);
    if (match?.[1] !== undefined) return Number(match[1]) * 1024;
  } catch {
    // Not Linux: free memory is the best figure there is.
  }
  return os.freemem();
}

async function diskFigures(): Promise<{ total: number | null; free: number | null }> {
  try {
    const figures = await statfs(process.cwd());
    return { total: Number(figures.blocks) * Number(figures.bsize), free: Number(figures.bavail) * Number(figures.bsize) };
  } catch {
    return { total: null, free: null };
  }
}

/** The newest `tournament-*.sql.gz` in the backup folder (restore safety copies are not backups of the day). */
async function newestBackup(directory: string): Promise<{ at: Date; size: number } | null> {
  try {
    let newest: { at: Date; size: number } | null = null;
    for (const name of await readdir(directory)) {
      if (!/^tournament-.*\.sql(\.gz)?$/.test(name)) continue;
      const info = await stat(path.join(directory, name));
      if (info.isFile() && (newest === null || info.mtime > newest.at)) newest = { at: info.mtime, size: info.size };
    }
    return newest;
  } catch {
    return null;
  }
}

export interface StatusService {
  /** Only the accounts named in STATUS_VIEWER_EMAILS may read the status. */
  read(principal: Principal): Promise<ServerStatus>;
}

export function createStatusService(context: ApplicationContext, viewers: ViewerCounter): StatusService {
  const backupDirectory = context.config.BACKUP_DIR ?? path.join(os.homedir(), 'backups');

  return {
    async read(principal) {
      if (!context.config.STATUS_VIEWER_EMAILS.includes(principal.email.toLowerCase())) {
        throw new ApplicationError('FORBIDDEN', 'Akun ini tidak boleh melihat status server');
      }
      const now = context.now();

      let databaseOk = true;
      let latencyMs: number | null = null;
      const started = performance.now();
      try {
        await context.db.execute(sql`select 1`);
        latencyMs = performance.now() - started;
      } catch {
        databaseOk = false;
      }

      const [memoryAvailableBytes, disk, backup] = await Promise.all([availableMemory(), diskFigures(), newestBackup(backupDirectory)]);
      const load = os.loadavg()[0];
      const readings: Readings = {
        checkedAt: now.toISOString(),
        app: { uptimeSeconds: Math.floor(process.uptime()), memoryBytes: process.memoryUsage().rss, nodeVersion: process.version },
        database: { ok: databaseOk, latencyMs: latencyMs === null ? null : Math.round(latencyMs * 10) / 10 },
        server: {
          cpuCount: os.availableParallelism(),
          // Windows reports no load average (always zero): say so rather than show a calm zero.
          load1: os.platform() === 'win32' || load === undefined ? null : Math.round(load * 100) / 100,
          memoryTotalBytes: os.totalmem(),
          memoryAvailableBytes,
          diskTotalBytes: disk.total,
          diskFreeBytes: disk.free,
          systemUptimeSeconds: Math.floor(os.uptime()),
        },
        backup: {
          lastAt: backup === null ? null : backup.at.toISOString(),
          lastSizeBytes: backup?.size ?? null,
          ageHours: backup === null ? null : Math.max(0, Math.floor((now.getTime() - backup.at.getTime()) / 3_600_000)),
        },
        realtime: { viewers: viewers.total() },
      };
      return { ...judgeStatus(readings), ...readings };
    },
  };
}
