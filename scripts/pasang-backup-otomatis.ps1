# Memasang backup otomatis database produksi ke komputer ini (tugas terjadwal Windows, tiap jam).
#   powershell -ExecutionPolicy Bypass -File scripts\pasang-backup-otomatis.ps1
#   ... -Folder "G:\My Drive\backup-turnamen"   simpan di folder lain (mis. yang tersinkron ke cloud)
#   ... -Ip 103.x.x.x                           setelah pindah ke server baru
#   ... -Hapus                                  lepas tugas terjadwalnya (file backup tidak dihapus)
# Berjalan hanya saat komputer menyala dan Anda sudah login. File backup berisi data pemain: jangan dibagikan.
param(
    [string]$Folder,
    [string]$Ip = '103.127.132.161',
    [switch]$Hapus
)
$ErrorActionPreference = 'Stop'
$taskName = 'Tournament Backup VPS'

if ($Hapus) {
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
    Write-Host "Tugas '$taskName' dilepas. File backup tidak dihapus."
    return
}

if (-not $Folder) {
    $Folder = Join-Path (Split-Path (Split-Path $PSScriptRoot)) 'backup\tournament'
}
New-Item -ItemType Directory -Force $Folder | Out-Null
$Folder = (Resolve-Path $Folder).Path

# Disalin ke folder backup supaya tetap jalan walaupun folder proyek dipindah atau ganti branch.
$script = Join-Path $Folder 'backup-vps.mjs'
Copy-Item (Join-Path $PSScriptRoot 'backup-vps.mjs') $script -Force
$node = (Get-Command node).Source

# conhost --headless: tidak ada jendela hitam yang berkedip tiap jam.
$action = New-ScheduledTaskAction -Execute 'conhost.exe' `
    -Argument "--headless `"$node`" `"$script`" --dir `"$Folder`" --host $Ip --notify"
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Hours 1)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 10)
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Force `
    -Description 'Menarik salinan database turnamen dari VPS tiap jam.' | Out-Null

Write-Host "Terpasang: '$taskName', tiap 1 jam."
Write-Host "Folder   : $Folder"
Write-Host "Catatan  : $Folder\backup.log"
