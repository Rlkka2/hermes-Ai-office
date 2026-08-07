param(
  [string]$BackupDirectory,
  [ValidateRange(1, 365)]
  [int]$KeepCount = 14
)

$ErrorActionPreference = "Stop"
$projectRoot = Split-Path -Parent $PSScriptRoot
$postgresRoot = if ($env:POSTGRES_ROOT) { $env:POSTGRES_ROOT } else { "D:\pgsql" }
$pgDumpExe = Join-Path $postgresRoot "bin\pg_dump.exe"
$pgRestoreExe = Join-Path $postgresRoot "bin\pg_restore.exe"
$pgReadyExe = Join-Path $postgresRoot "bin\pg_isready.exe"

if (-not $BackupDirectory) {
  $BackupDirectory = Join-Path (Split-Path -Parent $projectRoot) "backups\postgresql"
}
$BackupDirectory = [System.IO.Path]::GetFullPath($BackupDirectory)

foreach ($executable in @($pgDumpExe, $pgRestoreExe, $pgReadyExe)) {
  if (-not (Test-Path -LiteralPath $executable)) {
    throw "PostgreSQL executable not found: $executable"
  }
}

New-Item -ItemType Directory -Path $BackupDirectory -Force | Out-Null

& $pgReadyExe -h 127.0.0.1 -p 55432 -U postgres *> $null
$postgresWasRunning = $LASTEXITCODE -eq 0
if (-not $postgresWasRunning) {
  & (Join-Path $PSScriptRoot "start-postgres.ps1")
}

$timestamp = Get-Date -Format "yyyyMMdd_HHmmss"
$backupPath = Join-Path $BackupDirectory "hermes_workspace_$timestamp.dump"
$checksumPath = "$backupPath.sha256"

try {
  & $pgDumpExe -h 127.0.0.1 -p 55432 -U postgres -d hermes_workspace `
    --format=custom --compress=9 --no-owner --no-privileges --file=$backupPath
  if ($LASTEXITCODE -ne 0) { throw "pg_dump failed with exit code $LASTEXITCODE" }

  & $pgRestoreExe --list $backupPath *> $null
  if ($LASTEXITCODE -ne 0) { throw "Backup archive validation failed: $backupPath" }

  $checksum = (Get-FileHash -LiteralPath $backupPath -Algorithm SHA256).Hash.ToLowerInvariant()
  Set-Content -LiteralPath $checksumPath -Value "$checksum  $(Split-Path -Leaf $backupPath)" -Encoding ASCII

  $expired = Get-ChildItem -LiteralPath $BackupDirectory -Filter "hermes_workspace_*.dump" -File |
    Sort-Object LastWriteTime -Descending |
    Select-Object -Skip $KeepCount
  foreach ($item in $expired) {
    Remove-Item -LiteralPath $item.FullName -Force
    $expiredChecksum = "$($item.FullName).sha256"
    if (Test-Path -LiteralPath $expiredChecksum) {
      Remove-Item -LiteralPath $expiredChecksum -Force
    }
  }

  Write-Host "PostgreSQL backup completed: $backupPath"
  Write-Host "Archive verified; keeping the latest $KeepCount backups."
} catch {
  if (Test-Path -LiteralPath $backupPath) { Remove-Item -LiteralPath $backupPath -Force }
  if (Test-Path -LiteralPath $checksumPath) { Remove-Item -LiteralPath $checksumPath -Force }
  throw
} finally {
  if (-not $postgresWasRunning) {
    & (Join-Path $PSScriptRoot "stop-postgres.ps1")
  }
}
