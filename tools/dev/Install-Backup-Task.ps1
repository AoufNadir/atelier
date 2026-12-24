# Registers the daily Windows task «Raqmi Backup» for the current user (runs while logged on,
# and catches up if the computer was off). Re-running replaces this task only.
#   powershell -ExecutionPolicy Bypass -File .\tools\dev\Install-Backup-Task.ps1 [-At 14:00]
param([string]$At = '14:00', [string]$Destination)
$ErrorActionPreference = 'Stop'
$arguments = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$PSScriptRoot\Backup-Auto.ps1`""
if ($Destination) { $arguments += " -Destination `"$Destination`"" }
$action = New-ScheduledTaskAction -Execute (Get-Command powershell.exe).Source -Argument $arguments
$trigger = New-ScheduledTaskTrigger -Daily -At $At
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 2)
Register-ScheduledTask -TaskName 'Raqmi Backup' -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
Write-Host "OK: 'Raqmi Backup' runs daily at $At"
