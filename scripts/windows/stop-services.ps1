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
  if (Get-ScheduledTask -TaskPath $TaskPath -TaskName $n -ErrorAction SilentlyContinue) { Stop-ScheduledTask -TaskPath $TaskPath -TaskName $n; Write-Output "stopped task $n" }
}
# The task runs the supervisor inside a headless conhost; ending the task ends conhost but not
# necessarily the PowerShell supervisor, which would restart the service 30 s later. Stop the
# supervisors themselves (matched by their script name) before the services.
$scripts = @('start-engine\.ps1'); if (-not $EngineOnly) { $scripts += 'start-n8n\.ps1' }
foreach ($s in $scripts) {
  foreach ($proc in (Get-CimInstance Win32_Process -Filter "Name='powershell.exe' OR Name='pwsh.exe'" | Where-Object { [string]$_.CommandLine -match $s })) {
    Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
    Write-Output ("stopped supervisor {0} ({1})" -f $proc.ProcessId, ($s -replace '\\', ''))
  }
}
# Then the listeners, with their child processes (render workers, n8n task runner).
$ports = @(3810); if (-not $EngineOnly) { $ports += 5678 }
foreach ($port in $ports) {
  foreach ($c in (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)) {
    $proc = Get-CimInstance Win32_Process -Filter ("ProcessId={0}" -f $c.OwningProcess)
    $cmd = [string]$proc.CommandLine
    if (($port -eq 3810 -and $cmd -match 'service[\\/]server\.js') -or ($port -eq 5678 -and $cmd -match 'n8n')) {
      & taskkill.exe /PID $c.OwningProcess /T /F | Out-Null
      Write-Output ("stopped process {0} on port {1} (and its child processes)" -f $c.OwningProcess, $port)
    } else {
      Write-Output ("port {0} is held by an unexpected process {1}; not touching it: {2}" -f $port, $c.OwningProcess, $cmd)
    }
  }
}
