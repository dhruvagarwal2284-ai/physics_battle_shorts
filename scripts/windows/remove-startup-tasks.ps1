# Removes the two logon tasks (and stops what they started).
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\windows\remove-startup-tasks.ps1
$ErrorActionPreference = 'Continue'
& (Join-Path $PSScriptRoot 'stop-services.ps1')
foreach ($n in @('PhysicsBattleShorts-Engine', 'PhysicsBattleShorts-n8n')) {
  if (Get-ScheduledTask -TaskPath '\PhysicsBattleShorts\' -TaskName $n -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskPath '\PhysicsBattleShorts\' -TaskName $n -Confirm:$false
    Write-Output "removed task $n"
  }
}
