param(
  [ValidatePattern("^([01]\d|2[0-3]):[0-5]\d$")]
  [string]$At = "02:00",
  [ValidateRange(1, 365)]
  [int]$KeepCount = 14
)

$ErrorActionPreference = "Stop"
$taskName = "HermesWorkspacePostgresBackup"
$backupScript = Join-Path $PSScriptRoot "backup-postgres.ps1"
$powershellExe = Join-Path $PSHOME "powershell.exe"
$taskArguments = "-NoProfile -ExecutionPolicy Bypass -File `"$backupScript`" -KeepCount $KeepCount"
$runAt = [datetime]::Today.Add([timespan]::ParseExact($At, "hh\:mm", $null))

$action = New-ScheduledTaskAction -Execute $powershellExe -Argument $taskArguments
$trigger = New-ScheduledTaskTrigger -Daily -At $runAt
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$principal = New-ScheduledTaskPrincipal -UserId ([System.Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description "Hermes 工位 PostgreSQL 每日备份" -Force | Out-Null
Write-Host "Scheduled task registered: $taskName (daily at $At, keep $KeepCount backups)"
