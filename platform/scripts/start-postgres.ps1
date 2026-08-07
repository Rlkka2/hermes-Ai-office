$ErrorActionPreference = "Stop"

$postgresRoot = if ($env:POSTGRES_ROOT) { $env:POSTGRES_ROOT } else { "D:\pgsql" }
$projectRoot = Split-Path -Parent $PSScriptRoot
$dataDir = Join-Path $projectRoot ".postgres-data"
$postgresExe = Join-Path $postgresRoot "bin\postgres.exe"
$initdbExe = Join-Path $postgresRoot "bin\initdb.exe"
$readyExe = Join-Path $postgresRoot "bin\pg_isready.exe"

if (-not (Test-Path -LiteralPath $postgresExe)) {
  throw "PostgreSQL executable not found: $postgresExe"
}
if (-not (Test-Path -LiteralPath (Join-Path $dataDir "PG_VERSION"))) {
  & $initdbExe -D $dataDir -U postgres -A trust --encoding=UTF8 --locale=C
  if ($LASTEXITCODE -ne 0) { throw "PostgreSQL initialization failed" }
}

& $readyExe -h 127.0.0.1 -p 55432 -U postgres *> $null
if ($LASTEXITCODE -eq 0) {
  Write-Host "PostgreSQL is already running at 127.0.0.1:55432"
  exit 0
}

& node (Join-Path $PSScriptRoot "launch-detached.mjs") postgres
if ($LASTEXITCODE -ne 0) { throw "Failed to launch PostgreSQL" }

for ($attempt = 0; $attempt -lt 20; $attempt++) {
  Start-Sleep -Milliseconds 250
  & $readyExe -h 127.0.0.1 -p 55432 -U postgres *> $null
  if ($LASTEXITCODE -eq 0) {
    Write-Host "PostgreSQL started at 127.0.0.1:55432"
    exit 0
  }
}
throw "PostgreSQL startup timed out. Check postgres.stderr.log"
