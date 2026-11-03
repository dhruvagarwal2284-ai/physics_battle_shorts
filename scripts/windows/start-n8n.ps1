# Supervisor for the local n8n. Started at logon by the scheduled task
# \PhysicsBattleShorts\PhysicsBattleShorts-n8n (see install-startup-tasks.ps1), which runs it
# in a headless console (conhost.exe --headless): there is no window to close by accident, and
# Windows Terminal (the default terminal on Windows 11) never takes it over.
#
# NOTE: this starts your whole n8n instance, so every ACTIVE workflow in it runs too
# (not only the Physics Battle ones).
#
# - never starts a second n8n: while port 5678 is held by another n8n (e.g. one started by hand
#   with n8n start) it only watches, and takes over within ~30 s once that one stops
# - restarts a crashed n8n after 30 s, at most 5 times in a row (counter resets after 1 h up)
# - logs to output\service-logs\ (gitignored); the previous run's stdout/stderr are kept as *.prev.log
#
# Stop it with scripts\windows\stop-services.ps1 (stops this supervisor first, then n8n).
param([int]$Port = 5678, [int]$MaxRestarts = 5)
$ErrorActionPreference = 'Continue'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$LogDir = Join-Path $Root 'output\service-logs'
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$Log = Join-Path $LogDir 'n8n-supervisor.log'
function Write-Log([string]$m) { Add-Content -Path $Log -Value ("[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $m) }
function Test-Port([int]$p) { [bool](Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue) }
function Save-PreviousLog([string]$f) { if ((Test-Path $f) -and (Get-Item $f).Length -gt 0) { Move-Item -Force $f ($f -replace '\.log$', '.prev.log') } }

$n8n = (Get-Command n8n.cmd -ErrorAction SilentlyContinue).Source
if (-not $n8n) { Write-Log 'n8n.cmd was not found on PATH (npm global folder); cannot start n8n'; exit 1 }
Write-Log ("supervisor started (pid {0})" -f $PID)
# IPv4 first: this PC's IPv6 route to Google is broken (connects to googleapis.com over IPv6 time
# out), which made n8n's YouTube HTTP requests fail while curl over IPv4 worked.
if (-not ($env:NODE_OPTIONS -match 'dns-result-order')) { $env:NODE_OPTIONS = ("{0} --dns-result-order=ipv4first" -f $env:NODE_OPTIONS).Trim() }
$restarts = 0
$watching = $false
while ($true) {
  if (Test-Port $Port) {
    if (-not $watching) { Write-Log "port $Port is already in use (n8n is already running); watching it, will take over if it stops"; $watching = $true }
    Start-Sleep -Seconds 30
    continue
  }
  if ($watching) { Write-Log "port $Port is free again; taking over"; $watching = $false }
  $out = Join-Path $LogDir 'n8n.stdout.log'; $err = Join-Path $LogDir 'n8n.stderr.log'
  Save-PreviousLog $out; Save-PreviousLog $err
  Write-Log "starting n8n: $n8n start"
  $started = Get-Date
  $p = Start-Process -FilePath $n8n -ArgumentList 'start' -WorkingDirectory $env:USERPROFILE -NoNewWindow -PassThru `
       -RedirectStandardOutput $out -RedirectStandardError $err
  $null = $p.Handle
  Write-Log ("n8n running (launcher pid {0})" -f $p.Id)
  $p.WaitForExit()
  $code = $p.ExitCode
  $upMinutes = ((Get-Date) - $started).TotalMinutes
  if ($upMinutes -gt 60) { $restarts = 0 }
  $restarts++
  if ($restarts -gt $MaxRestarts) { Write-Log "n8n exited (code $code) $restarts times in a row; giving up - see n8n.stderr.log / n8n.stderr.prev.log"; exit 1 }
  Write-Log ("n8n exited with code {0} after {1:N1} min; restart {2}/{3} in 30 s" -f $code, $upMinutes, $restarts, $MaxRestarts)
  Start-Sleep -Seconds 30
}
