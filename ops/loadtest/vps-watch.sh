# Dijalankan DI VPS lewat ssh oleh vps-watch.mjs. Mencetak satu baris tiap 2 detik:
#   S <cpu server %> <beban 1 menit> <memori tersedia MB> <cpu API % dari 1 core> <cpu web % dari 1 core>
cores=$(nproc)
ticks() { [ -n "$1" ] && awk '{print $14+$15}' "/proc/$1/stat" 2>/dev/null || echo 0; }
api_pid=$(pgrep -f 'api/dist/server.js' | head -1)
web_pid=$(pgrep -f 'web/apps/web/server.js' | head -1)
prev_total=0; prev_idle=0; prev_api=0; prev_web=0
while true; do
  read -r _ u n s i w q sq _ < /proc/stat
  total=$((u+n+s+i+w+q+sq)); idle=$((i+w))
  dt=$((total-prev_total)); di=$((idle-prev_idle))
  a=$(ticks "$api_pid"); b=$(ticks "$web_pid")
  if [ "$prev_total" -gt 0 ] && [ "$dt" -gt 0 ]; then
    cpu=$(( 100*(dt-di)/dt )); apicpu=$(( 100*(a-prev_api)*cores/dt )); webcpu=$(( 100*(b-prev_web)*cores/dt ))
  else cpu=0; apicpu=0; webcpu=0; fi
  prev_total=$total; prev_idle=$idle; prev_api=$a; prev_web=$b
  load=$(cut -d' ' -f1 /proc/loadavg)
  mem=$(awk '/MemAvailable/ {print int($2/1024)}' /proc/meminfo)
  echo "S $cpu $load $mem $apicpu $webcpu"
  sleep 2
done
