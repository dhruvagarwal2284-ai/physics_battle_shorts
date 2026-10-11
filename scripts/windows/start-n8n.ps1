# Supervisor for the local n8n. Started at logon by the scheduled task
# \PhysicsBattleShorts\PhysicsBattleShorts-n8n (see install-startup-tasks.ps1).
#
# NOTE: this starts your whole n8n instance, so every ACTIVE workflow in it runs too
# (not only the Physics Battle ones).
#
# - never starts a second n8n: if port 5678 is already listening it exits
# - restarts a crashed n8n after 30 s, at most 5 times in a row (counter resets after 1 h up)
# - logs to output\service-logs\ (gitignored)
param([int]$Port = 5678, [int]$MaxRestarts = 5)
$ErrorActionPreference = 'Continue'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$LogDir = Join-Path $Root 'output\service-logs'
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$Log = Join-Path $LogDir 'n8n-supervisor.log'
function Write-Log([string]$m) { Add-Content -Path $Log -Value ("[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $m) }
function Test-Port([int]$p) { [bool](Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue) }

$n8n = (Get-Command n8n.cmd -ErrorAction SilentlyContinue).Source
if (-not $n8n) { Write-Log 'n8n.cmd was not found on PATH (npm global folder); cannot start n8n'; exit 1 }
$restarts = 0
while ($true) {
  if (Test-Port $Port) { Write-Log "port $Port is already in use (n8n is already running); supervisor exits without starting another"; exit 0 }
  Write-Log "starting n8n: $n8n start"
  $started = Get-Date
  $p = Start-Process -FilePath $n8n -ArgumentList 'start' -WorkingDirectory $env:USERPROFILE -NoNewWindow -PassThru `
       -RedirectStandardOutput (Join-Path $LogDir 'n8n.stdout.log') -RedirectStandardError (Join-Path $LogDir 'n8n.stderr.log')
  $null = $p.Handle
  $p.WaitForExit()
  $code = $p.ExitCode
  $upMinutes = ((Get-Date) - $started).TotalMinutes
  if ($upMinutes -gt 60) { $restarts = 0 }
  $restarts++
  if ($restarts -gt $MaxRestarts) { Write-Log "n8n exited (code $code) $restarts times in a row; giving up - see n8n.stderr.log"; exit 1 }
  Write-Log ("n8n exited with code {0} after {1:N1} min; restart {2}/{3} in 30 s" -f $code, $upMinutes, $restarts, $MaxRestarts)
  Start-Sleep -Seconds 30
}
