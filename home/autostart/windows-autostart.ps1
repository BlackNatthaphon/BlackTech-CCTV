# Run once in PowerShell "Run as administrator" from the BlackTech-CCTV folder:
#   powershell -ExecutionPolicy Bypass -File home\autostart\windows-autostart.ps1 -Go2rtc C:\BlackTech-CCTV\go2rtc.exe
# Registers go2rtc and the PTZ API to start at boot (before anyone logs in) and restart if they stop.
# cloudflared starts on its own via `cloudflared service install` (see README).
param(
  [Parameter(Mandatory = $true)][string]$Go2rtc,
  [string]$Python = ''
)
$ErrorActionPreference = 'Stop'
$root = Resolve-Path (Join-Path $PSScriptRoot '..\..')
# The task runs as SYSTEM, so use the venv (python-miio is installed there), not the user's Python.
if (-not $Python) { $Python = Join-Path $root 'home\ptz\.venv\Scripts\python.exe' }
if (-not (Test-Path $Python)) { throw "ไม่พบ $Python (สร้าง venv ตาม README ก่อน)" }
$config = Join-Path $root 'home\go2rtc.yaml'
if (-not (Test-Path $config)) { throw "ไม่พบ $config (คัดลอกจาก home\go2rtc.example.yaml ก่อน)" }

$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero)
$trigger = New-ScheduledTaskTrigger -AtStartup
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -RunLevel Highest

$tasks = @{
  'BlackTech-CCTV go2rtc'  = New-ScheduledTaskAction -Execute $Go2rtc -Argument "-config `"$config`"" -WorkingDirectory (Split-Path $Go2rtc)
  'BlackTech-CCTV PTZ API' = New-ScheduledTaskAction -Execute $Python -Argument "`"$root\home\ptz\ptz_api.py`"" -WorkingDirectory "$root\home\ptz"
}
foreach ($name in $tasks.Keys) {
  Register-ScheduledTask -TaskName $name -Action $tasks[$name] -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
  Start-ScheduledTask -TaskName $name
  Write-Host "ตั้งให้ '$name' รันตอนเปิดเครื่องแล้ว"
}
