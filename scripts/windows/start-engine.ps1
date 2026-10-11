# Supervisor for the Physics Battle engine. Started at logon by the scheduled task
# \PhysicsBattleShorts\PhysicsBattleShorts-Engine (see install-startup-tasks.ps1).
#
# - never starts a second engine: if port 3810 is already listening it exits
# - restarts a crashed engine after 30 s, at most 5 times in a row (counter resets after 1 h up)
# - logs to output\service-logs\ (gitignored)
param([int]$Port = 3810, [int]$MaxRestarts = 5)
$ErrorActionPreference = 'Continue'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$LogDir = Join-Path $Root 'output\service-logs'
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$Log = Join-Path $LogDir 'engine-supervisor.log'
function Write-Log([string]$m) { Add-Content -Path $Log -Value ("[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $m) }
function Test-Port([int]$p) { [bool](Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort $p -State Listen -ErrorAction SilentlyContinue) }

$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { Write-Log 'node was not found on PATH; cannot start the engine'; exit 1 }
$restarts = 0
while ($true) {
  if (Test-Port $Port) { Write-Log "port $Port is already in use (an engine is already running); supervisor exits without starting another"; exit 0 }
  Write-Log "starting engine: $node service/server.js (cwd $Root)"
  $started = Get-Date
  $p = Start-Process -FilePath $node -ArgumentList 'service/server.js' -WorkingDirectory $Root -NoNewWindow -PassThru `
       -RedirectStandardOutput (Join-Path $LogDir 'engine.stdout.log') -RedirectStandardError (Join-Path $LogDir 'engine.stderr.log')
  $null = $p.Handle   # keeps the handle so ExitCode is available after the process ends
  $p.WaitForExit()
  $code = $p.ExitCode
  $upMinutes = ((Get-Date) - $started).TotalMinutes
  if ($code -eq 2) { Write-Log 'engine refused to start because its port is in use (exit 2); supervisor exits'; exit 0 }
  if ($upMinutes -gt 60) { $restarts = 0 }
  $restarts++
  if ($restarts -gt $MaxRestarts) { Write-Log "engine exited (code $code) $restarts times in a row; giving up - see engine.stderr.log"; exit 1 }
  Write-Log ("engine exited with code {0} after {1:N1} min; restart {2}/{3} in 30 s" -f $code, $upMinutes, $restarts, $MaxRestarts)
  Start-Sleep -Seconds 30
}
