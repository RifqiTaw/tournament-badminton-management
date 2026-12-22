<?php

/*
 * Deploy ke VPS produksi dengan Deployer (https://deployer.org).
 *
 * Deployer TIDAK membangun aplikasi. Paket sudah dibuat sebelumnya oleh `npm run deploy:build`
 * (di GitHub Actions) di folder deploy-vps/. Tugas Deployer hanya memasang paket itu di server
 * dengan cara yang bisa dibatalkan:
 *
 *   /home/tournament/app/
 *     releases/1, releases/2, ...   <- satu folder per deploy, lengkap dengan node_modules-nya
 *     current -> releases/N         <- symlink; inilah versi yang sedang jalan
 *     .dep/                         <- catatan Deployer (daftar rilis, kunci deploy)
 *
 * Deploy = siapkan folder rilis baru sampai lengkap, baru pindahkan symlink `current` (satu
 * langkah atomik), lalu mulai ulang pm2. Rollback = pindahkan symlink ke rilis sebelumnya.
 *
 * Perintah (dari folder ops/deployer, setelah `composer install`):
 *   vendor/bin/dep deploy              pasang paket di deploy-vps/ sebagai rilis baru
 *   vendor/bin/dep rollback            kembali ke rilis sebelumnya
 *   vendor/bin/dep releases            daftar rilis (yang bermasalah ditandai "bad")
 *   vendor/bin/dep run 'pm2 status'    jalankan perintah apa saja di server
 *
 * Pengaturan lewat environment:
 *   VPS_HOST   alamat server (bawaan: IP produksi)
 *   VPS_KEY    lokasi kunci SSH pribadi (bawaan: kunci yang dikenali ssh di komputer ini)
 *   GITHUB_SHA diisi otomatis oleh GitHub Actions; dicatat sebagai REVISION rilis
 *
 * Latihan tanpa menyentuh aplikasi yang sedang jalan (tanpa restart pm2, di folder lain):
 *   vendor/bin/dep deploy -o deploy_path=/home/tournament/app-latihan -o restart=0
 */

namespace Deployer;

require 'recipe/common.php';

$root = dirname(__DIR__, 2);

set('application', 'tournament');
set('what', 'tournament');
set('keep_releases', 5);
// `npm install` di server bisa memakan beberapa menit; bawaan Deployer cuma 5 menit.
set('default_timeout', 900);
// restart=0 melewati restart pm2 dan cek kesehatan (dipakai untuk latihan).
set('restart', true);
set('artifacts', $root . '/deploy-vps');
set('target', fn () => getenv('GITHUB_SHA') ? substr(getenv('GITHUB_SHA'), 0, 9) : 'manual');
// Multiplexing SSH memakai socket Unix yang tidak ada di Windows.
set('ssh_multiplexing', PHP_OS_FAMILY !== 'Windows');

$vps = host('vps')
    ->setHostname(getenv('VPS_HOST') ?: '103.127.132.161')
    ->setRemoteUser('tournament')
    ->setDeployPath('/home/tournament/app')
    // Tolak server yang kuncinya tidak dikenal (cegah penyadapan). Di GitHub Actions,
    // known_hosts diisi dari secret VPS_KNOWN_HOSTS.
    ->setSshArguments(['-o StrictHostKeyChecking=yes', '-o BatchMode=yes']);
if (getenv('VPS_KEY')) {
    $vps->setIdentityFile(getenv('VPS_KEY'));
}

// ---------------------------------------------------------------------------------------------
// Langkah-langkah deploy
// ---------------------------------------------------------------------------------------------

desc('Memeriksa paket hasil build ada di komputer ini');
task('app:check_artifacts', function () {
    foreach (['tournament-api', 'tournament-web'] as $name) {
        $dir = get('artifacts') . "/$name";
        if (!is_file("$dir/package.json") || !is_file("$dir/.env")) {
            throw new \RuntimeException("Paket $dir belum ada. Jalankan dulu: npm run deploy:build -- --env .env.vps --out deploy-vps");
        }
    }
});

desc('Mengirim paket api dan web ke folder rilis baru di server');
task('app:upload', function () {
    // Garis miring di akhir sumber = kirim ISI folder, bukan folder itu sendiri.
    upload(get('artifacts') . '/tournament-api/', '{{release_path}}/api/');
    upload(get('artifacts') . '/tournament-web/', '{{release_path}}/web/');
    // Konfigurasi pm2 ikut di dalam rilis, jadi rollback ikut mengembalikan konfigurasinya.
    upload(dirname(__DIR__) . '/vps/ecosystem.config.cjs', '{{release_path}}/ecosystem.config.cjs');
    run('echo ' . escapeshellarg(getenv('GITHUB_SHA') ?: 'manual') . ' > {{release_path}}/REVISION');
});

desc('Memasang dependensi (npm install) di dalam folder rilis, sebelum rilis dipakai');
task('app:install', function () {
    foreach (['api', 'web'] as $part) {
        run("cd {{release_path}}/$part && npm install --omit=dev --no-audit --no-fund --loglevel=error");
    }
});

desc('Menyalin skrip backup terbaru ke ~/ops (dipanggil cron jam 02.00)');
task('app:sync_ops', function () {
    upload(dirname(__DIR__) . '/vps/backup-database.sh', '/home/tournament/ops/backup-database.sh');
});

desc('Menjalankan ulang aplikasi dari folder current lewat pm2');
task('app:restart', function () {
    if (!get('restart')) {
        warning('restart=0: pm2 tidak disentuh, aplikasi yang sedang jalan tidak berubah.');
        return;
    }
    // Hapus lalu mulai lagi (bukan reload): pm2 mencatat folder kerja saat pertama dibuat,
    // dan reload tidak mengubahnya. Dengan begini konfigurasi di rilis selalu yang berlaku.
    // Aplikasi hanya 1 proses (Socket.IO menyimpan penonton di memori), jadi reload pun tetap
    // ada jeda beberapa detik.
    run('pm2 delete tournament-api tournament-web || true');
    run('pm2 start {{current_path}}/ecosystem.config.cjs --update-env');
    run('pm2 save');
});

desc('Menunggu API dan web menjawab sehat setelah dijalankan');
task('app:health', function () {
    if (!get('restart')) {
        return;
    }
    $checks = [
        'API' => 'http://127.0.0.1:3002/health',
        'web' => 'http://127.0.0.1:3001/',
    ];
    foreach ($checks as $name => $url) {
        $healthy = false;
        // Sampai 90 detik: saat start, API menjalankan migrasi database dulu.
        for ($try = 1; $try <= 30; $try++) {
            if (test("curl -fsS -o /dev/null --max-time 5 $url")) {
                $healthy = true;
                break;
            }
            sleep(3);
        }
        if (!$healthy) {
            throw new \RuntimeException("$name tidak menjawab sehat di $url setelah 90 detik.");
        }
        info("$name sehat");
    }
});

desc('Memindahkan symlink current ke rilis baru, restart, cek kesehatan; batalkan kalau gagal');
task('app:go_live', function () {
    invoke('deploy:symlink');
    try {
        invoke('app:restart');
        invoke('app:health');
    } catch (\Throwable $failure) {
        writeln('<error>Rilis baru tidak sehat. Mengembalikan ke rilis sebelumnya...</error>');
        try {
            invoke('rollback');
            invoke('app:restart');
            invoke('app:health');
            writeln('<info>Rilis sebelumnya berjalan lagi. Rilis yang gagal ditandai bad.</info>');
        } catch (\Throwable $rollbackFailure) {
            // Contoh: deploy pertama, belum ada rilis lama untuk kembali.
            writeln('<error>Rollback otomatis gagal: ' . $rollbackFailure->getMessage() . '</error>');
            writeln('<error>Periksa manual: pm2 status dan pm2 logs tournament-api --lines 50</error>');
        }
        throw $failure;
    }
});

task('deploy', [
    'app:check_artifacts',
    'deploy:info',
    'deploy:setup',
    'deploy:lock',
    'deploy:release',
    'app:upload',
    'app:install',
    'app:sync_ops',
    'app:go_live',
    'deploy:unlock',
    'deploy:cleanup',
    'deploy:success',
])->desc('Memasang paket di deploy-vps/ sebagai rilis baru');

// Kalau deploy gagal di tengah, lepaskan kunci supaya deploy berikutnya tidak tertahan.
after('deploy:failed', 'deploy:unlock');

// `dep rollback` hanya memindahkan symlink. Aplikasi harus dijalankan ulang agar membaca rilis lama,
// lalu dicek sehat.
after('rollback', 'app:restart');
after('rollback', 'app:health');
