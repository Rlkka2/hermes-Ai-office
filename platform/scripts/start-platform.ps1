$ErrorActionPreference = "Stop"
$projectRoot = Split-Path -Parent $PSScriptRoot
$postgresRoot = if ($env:POSTGRES_ROOT) { $env:POSTGRES_ROOT } else { "D:\pgsql" }
$psqlExe = Join-Path $postgresRoot "bin\psql.exe"
$createdbExe = Join-Path $postgresRoot "bin\createdb.exe"
$apiHost = if ($env:API_HOST) { $env:API_HOST } else { "127.0.0.1" }
$apiPort = if ($env:API_PORT) { [int]$env:API_PORT } else { 3000 }
$webHost = if ($env:WEB_HOST) { $env:WEB_HOST } else { "127.0.0.1" }
$webPort = if ($env:WEB_PORT) { [int]$env:WEB_PORT } else { 5173 }

& (Join-Path $PSScriptRoot "start-postgres.ps1")

$databaseExists = & $psqlExe -h 127.0.0.1 -p 55432 -U postgres -d postgres -tAc `
  "SELECT 1 FROM pg_database WHERE datname='hermes_workspace'"
if ($databaseExists -ne "1") {
  & $createdbExe -h 127.0.0.1 -p 55432 -U postgres hermes_workspace
  if ($LASTEXITCODE -ne 0) { throw "Failed to create hermes_workspace database" }
}

Push-Location $projectRoot
try {
  npm.cmd run db:migrate
  npm.cmd run db:seed

  $apiListening = Get-NetTCPConnection -LocalPort $apiPort -State Listen -ErrorAction SilentlyContinue
  if (-not $apiListening) {
    & node (Join-Path $PSScriptRoot "launch-detached.mjs") api
    if ($LASTEXITCODE -ne 0) { throw "Failed to launch API" }
  }

  $webListening = Get-NetTCPConnection -LocalPort $webPort -State Listen -ErrorAction SilentlyContinue
  if (-not $webListening) {
    & node (Join-Path $PSScriptRoot "launch-detached.mjs") web
    if ($LASTEXITCODE -ne 0) { throw "Failed to launch Web" }
  }
} finally {
  Pop-Location
}

Write-Host "Platform services:"
Write-Host "  Web: http://$webHost`:$webPort"
Write-Host "  API: http://$apiHost`:$apiPort/api/v1/health"
Write-Host "Logs: *.stdout.log and *.stderr.log in the platform directory"
