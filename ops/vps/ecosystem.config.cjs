// pm2: menjalankan API dan web, dan menghidupkannya lagi kalau mati atau server restart.
// Dipakai oleh Deployer (ops/deployer/deploy.php), yang mengirim file ini ikut di dalam tiap rilis.
// Lokasi aplikasi: /home/tournament/app/current/{api,web}. `current` adalah symlink ke rilis yang
// sedang aktif (releases/N), jadi pindah rilis atau rollback tidak mengubah isi file ini.
//
// API sengaja HANYA 1 proses: Socket.IO di aplikasi ini menyimpan daftar penonton di memori
// satu proses. Dua proses akan membuat sebagian layar tidak menerima skor langsung.
const home = '/home/tournament/app/current';

module.exports = {
  apps: [
    {
      name: 'tournament-api',
      cwd: `${home}/api/apps/api`,
      script: 'dist/server.js',
      instances: 1,
      exec_mode: 'fork',
      env: { NODE_ENV: 'production', PORT: 3002 },
      max_memory_restart: '700M',
      kill_timeout: 8000,
      time: true,
    },
    {
      name: 'tournament-web',
      cwd: `${home}/web/apps/web`,
      script: 'server.js',
      instances: 1,
      exec_mode: 'fork',
      env: { NODE_ENV: 'production', PORT: 3001 },
      // Under a crowd every score refreshes every open public page on this server, and
      // Node leaves the garbage until its heap is large: at 700M pm2 restarted it every
      // few minutes on game day (9 Dec 2026). A 1G heap makes it collect sooner; the
      // restart limit stays above that, for a real leak only.
      node_args: '--max-old-space-size=1024',
      max_memory_restart: '1500M',
      kill_timeout: 8000,
      time: true,
    },
  ],
};
