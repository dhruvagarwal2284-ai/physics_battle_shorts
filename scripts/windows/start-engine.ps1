# Supervisor for the Physics Battle engine. Started at logon by the scheduled task
# \PhysicsBattleShorts\PhysicsBattleShorts-Engine (see install-startup-tasks.ps1), which runs it
# in a headless console (conhost.exe --headless): there is no window to close by accident, and
# Windows Terminal (the default terminal on Windows 11) never takes it over.
#
# - never starts a second engine: while port 3810 is held by another engine (e.g. one started by
#   hand with npm run engine) it only watches, and takes over within ~30 s once that one stops
# - restarts a crashed engine after 30 s, at most 5 times in a row (counter resets after 1 h up)
# - logs to output\service-logs\ (gitignored); the previous run's stdout/stderr are kept as *.prev.log
#
# Stop it with scripts\windows\stop-services.ps1 (stops this supervisor first, then the engine).
param([int]$Port = 3810, [int]$MaxRestarts = 5)
$ErrorActionPreference = 'Continue'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$LogDir = Join-Path $Root 'output\service-logs'
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$Log = Join-Path $LogDir 'engine-supervisor.log'
function Write-Log([string]$m) { Add-Content -Path $Log -Value ("[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $m) }
function Test-Port([int]$p) { [bool](Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort $p -State Listen -ErrorAction SilentlyContinue) }
function Save-PreviousLog([string]$f) { if ((Test-Path $f) -and (Get-Item $f).Length -gt 0) { Move-Item -Force $f ($f -replace '\.log$', '.prev.log') } }

$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { Write-Log 'node was not found on PATH; cannot start the engine'; exit 1 }
Write-Log ("supervisor started (pid {0})" -f $PID)
# IPv4 first (Groq, Instagram, GitHub calls): this PC's IPv6 route is broken, see start-n8n.ps1.
if (-not ($env:NODE_OPTIONS -match 'dns-result-order')) { $env:NODE_OPTIONS = ("{0} --dns-result-order=ipv4first" -f $env:NODE_OPTIONS).Trim() }
$restarts = 0
$watching = $false
while ($true) {
  if (Test-Port $Port) {
    if (-not $watching) { Write-Log "port $Port is already in use (an engine is already running); watching it, will take over if it stops"; $watching = $true }
    Start-Sleep -Seconds 30
    continue
  }
  if ($watching) { Write-Log "port $Port is free again; taking over"; $watching = $false }
  $out = Join-Path $LogDir 'engine.stdout.log'; $err = Join-Path $LogDir 'engine.stderr.log'
  Save-PreviousLog $out; Save-PreviousLog $err
  Write-Log "starting engine: $node service/server.js (cwd $Root)"
  $started = Get-Date
  $p = Start-Process -FilePath $node -ArgumentList 'service/server.js' -WorkingDirectory $Root -NoNewWindow -PassThru `
       -RedirectStandardOutput $out -RedirectStandardError $err
  $null = $p.Handle   # keeps the handle so ExitCode is available after the process ends
  Write-Log ("engine running as pid {0}" -f $p.Id)
  $p.WaitForExit()
  $code = $p.ExitCode
  $upMinutes = ((Get-Date) - $started).TotalMinutes
  if ($code -eq 2) { Write-Log 'engine refused to start because its port is in use (exit 2); watching the running one'; Start-Sleep -Seconds 30; continue }
  if ($upMinutes -gt 60) { $restarts = 0 }
  $restarts++
  if ($restarts -gt $MaxRestarts) { Write-Log "engine exited (code $code) $restarts times in a row; giving up - see engine.stderr.log / engine.stderr.prev.log"; exit 1 }
  Write-Log ("engine exited with code {0} after {1:N1} min; restart {2}/{3} in 30 s" -f $code, $upMinutes, $restarts, $MaxRestarts)
  Start-Sleep -Seconds 30
}
