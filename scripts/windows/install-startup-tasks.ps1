# Registers two per-user logon tasks under \PhysicsBattleShorts\:
#   PhysicsBattleShorts-Engine  -> start-engine.ps1 (engine on 127.0.0.1:3810)
#   PhysicsBattleShorts-n8n     -> start-n8n.ps1    (n8n on :5678, 30 s after logon)
# Both: run only while you are logged on (no stored password), one instance at a time
# (MultipleInstances IgnoreNew), no time limit, keep running on battery, Task Scheduler restart
# on failure (3 x 1 min) on top of the supervisor's own restart loop.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\windows\install-startup-tasks.ps1 [-StartNow]
param([switch]$StartNow)
$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$User = "$env:USERDOMAIN\$env:USERNAME"
$TaskPath = '\PhysicsBattleShorts\'
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
$principal = New-ScheduledTaskPrincipal -UserId $User -LogonType Interactive -RunLevel Limited
$tasks = @(
  @{ Name = 'PhysicsBattleShorts-Engine'; Script = 'start-engine.ps1'; Delay = 'PT0S'; Desc = 'Physics Battle Shorts engine (127.0.0.1:3810), single instance, supervised restarts' },
  @{ Name = 'PhysicsBattleShorts-n8n'; Script = 'start-n8n.ps1'; Delay = 'PT30S'; Desc = 'Local n8n (port 5678) for the Physics Battle Shorts daily workflow, single instance, supervised restarts' }
)
# The supervisor runs in a HEADLESS console (conhost.exe --headless). Started as plain
# powershell.exe, Windows 11 hands the console to Windows Terminal (its default terminal), which
# ignores -WindowStyle Hidden: a visible terminal window appears at logon, and closing it kills the
# supervisor and the service with STATUS_CONTROL_C_EXIT (task result 3221225786 / 0xC000013A).
$conhost = Join-Path $env:WINDIR 'System32\conhost.exe'
foreach ($t in $tasks) {
  $arg = '--headless powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}"' -f (Join-Path $PSScriptRoot $t.Script)
  $action = New-ScheduledTaskAction -Execute $conhost -Argument $arg -WorkingDirectory $Root
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User $User
  $trigger.Delay = $t.Delay
  Register-ScheduledTask -TaskName $t.Name -TaskPath $TaskPath -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description $t.Desc -Force | Out-Null
  Write-Output ("registered {0}{1}" -f $TaskPath, $t.Name)
}
if ($StartNow) {
  foreach ($t in $tasks) { Start-ScheduledTask -TaskPath $TaskPath -TaskName $t.Name; Write-Output ("started {0}" -f $t.Name) }
}
