# Stops the Physics Battle automation processes now (they start again at the next logon unless
# you also run remove-startup-tasks.ps1 or disable the tasks).
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\windows\stop-services.ps1 [-EngineOnly]
#
# Stopping n8n stops EVERY workflow in your n8n instance, not only the Physics Battle ones.
param([switch]$EngineOnly)
$ErrorActionPreference = 'Continue'
$TaskPath = '\PhysicsBattleShorts\'
$names = @('PhysicsBattleShorts-Engine')
if (-not $EngineOnly) { $names += 'PhysicsBattleShorts-n8n' }
foreach ($n in $names) {
  if (Get-ScheduledTask -TaskPath $TaskPath -TaskName $n -ErrorAction SilentlyContinue) { Stop-ScheduledTask -TaskPath $TaskPath -TaskName $n; Write-Output "stopped task $n (supervisor)" }
}
# The supervisors start node as a separate process, so stop the listeners themselves too.
$ports = @(3810); if (-not $EngineOnly) { $ports += 5678 }
foreach ($port in $ports) {
  foreach ($c in (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)) {
    $proc = Get-CimInstance Win32_Process -Filter ("ProcessId={0}" -f $c.OwningProcess)
    $cmd = [string]$proc.CommandLine
    if (($port -eq 3810 -and $cmd -match 'service[\\/]server\.js') -or ($port -eq 5678 -and $cmd -match 'n8n')) {
      Stop-Process -Id $c.OwningProcess -Force
      Write-Output ("stopped process {0} on port {1}" -f $c.OwningProcess, $port)
    } else {
      Write-Output ("port {0} is held by an unexpected process {1}; not touching it: {2}" -f $port, $c.OwningProcess, $cmd)
    }
  }
}
