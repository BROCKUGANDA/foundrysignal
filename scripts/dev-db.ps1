<#
.SYNOPSIS
  Manage the throwaway local PostgreSQL cluster used for FoundrySignal development on this workstation.

.DESCRIPTION
  The development database lives in the temp folder and does not survive a machine restart.
  This script makes its lifecycle explicit and idempotent:
    status  - report whether the cluster exists, is running and accepts connections
    init    - create the cluster (refuses to touch a non-empty data directory without -Force)
    start   - start the server; refuses to start a second postmaster on the same data directory
    stop    - stop the server (fast mode)
    ensure  - init if missing, start if stopped, create the application database if missing

  Credentials and database name are read from the repository .env DATABASE_URL when present,
  so nothing is duplicated here. Never use these local credentials outside localhost.

.EXAMPLE
  pwsh scripts/dev-db.ps1 ensure
#>
param(
  [ValidateSet("status", "init", "start", "stop", "ensure")]
  [string]$Action = "ensure",
  [string]$DataDir = "$env:TEMP\opencode\fs-pgdata",
  [int]$Port = 55433,
  [string]$PgBin = $(if ($env:FOUNDRYSIGNAL_PG_BIN) { $env:FOUNDRYSIGNAL_PG_BIN } else { "C:\Program Files\PostgreSQL\17\bin" }),
  [switch]$Force
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
$logFile = Join-Path (Split-Path -Parent $DataDir) "fs-pg.log"

function Get-DbConfig {
  $cfg = @{ User = "foundrysignal"; Password = $null; Database = "foundrysignal"; Host = "127.0.0.1" }
  $envFile = Join-Path $repoRoot ".env"
  if (Test-Path $envFile) {
    $line = Select-String -Path $envFile -Pattern '^DATABASE_URL=' | Select-Object -First 1
    if ($line) {
      $url = ($line.Line -split '=', 2)[1]
      if ($url -match 'postgres(?:ql)?://([^:]+):([^@]+)@([^:/]+):(\d+)/([A-Za-z0-9_]+)') {
        $cfg.User = $Matches[1]; $cfg.Password = $Matches[2]
        $cfg.Host = $Matches[3]; $cfg.Database = $Matches[5]
        if ([int]$Matches[4] -ne $Port) {
          Write-Warning "DATABASE_URL uses port $($Matches[4]) but this script was given -Port $Port."
        }
      }
    }
  }
  if (-not $cfg.Password) { throw "No password: set DATABASE_URL in .env or pass a configured cluster." }
  return $cfg
}

function Test-PgTools {
  foreach ($tool in @("pg_ctl.exe", "pg_isready.exe", "initdb.exe")) {
    if (-not (Test-Path (Join-Path $PgBin $tool))) { throw "PostgreSQL tool not found: $(Join-Path $PgBin $tool). Set FOUNDRYSIGNAL_PG_BIN." }
  }
}

function Test-ServerRunning {
  & (Join-Path $PgBin "pg_isready.exe") -h 127.0.0.1 -p $Port *> $null
  return ($LASTEXITCODE -eq 0)
}

function Test-LivePostmaster {
  # A stale postmaster.pid left by a crash must not block a restart, but a live
  # postmaster on the same data directory MUST block it: two servers sharing one
  # data directory is exactly the race that corrupted this cluster once.
  $pidFile = Join-Path $DataDir "postmaster.pid"
  if (-not (Test-Path $pidFile)) { return $false }
  $pidLine = (Get-Content $pidFile -TotalCount 1).Trim()
  if (-not ($pidLine -match '^\d+$')) { return $false }
  $proc = Get-Process -Id ([int]$pidLine) -ErrorAction SilentlyContinue
  return [bool]$proc
}

function Invoke-Init {
  if ((Test-Path $DataDir) -and (Get-ChildItem $DataDir -Force | Select-Object -First 1) -and -not $Force) {
    throw "Data directory $DataDir is not empty. Refusing to initialise over it (use -Force to discard)."
  }
  if ($Force -and (Test-Path $DataDir)) { Remove-Item -Recurse -Force $DataDir }
  $cfg = Get-DbConfig
  $pwFile = Join-Path $env:TEMP "fs-pgpw-$PID.txt"
  Set-Content -NoNewline -Encoding ascii $pwFile $cfg.Password
  try {
    # UTF-8 from the start: initdb on Windows otherwise inherits the ANSI code
    # page (e.g. WIN1252) as the server encoding, and any non-ASCII app text
    # then fails to persist with SQLSTATE 22P05.
    & (Join-Path $PgBin "initdb.exe") -D $DataDir -U $cfg.User -A scram-sha-256 "--pwfile=$pwFile" --encoding=UTF8 --locale=C | Out-Null
  } finally {
    Remove-Item -Force $pwFile -ErrorAction SilentlyContinue
  }
  Write-Host "Initialised cluster at $DataDir"
}

function Invoke-Start {
  if (Test-ServerRunning) { Write-Host "PostgreSQL already accepting connections on port $Port."; return }
  if (Test-LivePostmaster) { throw "A live postmaster already owns $DataDir. Refusing to start a second one (this corrupts the cluster). Use 'stop' first." }
  # Remove a stale pid file only after proving the process is dead.
  $pidFile = Join-Path $DataDir "postmaster.pid"
  if (Test-Path $pidFile) { Remove-Item -Force $pidFile }
  # The postmaster inherits pg_ctl's stdout/stderr handles. If those are the
  # caller's pipe, the caller never sees EOF and the command hangs even though
  # the server started. Redirecting to files at the OS level detaches it.
  $outLog = "$logFile.pgctl.out"
  $errLog = "$logFile.pgctl.err"
  $proc = Start-Process -FilePath (Join-Path $PgBin "pg_ctl.exe") `
    -ArgumentList @('-D', "`"$DataDir`"", '-l', "`"$logFile`"", '-o', "`"-p $Port`"", '-w', 'start') `
    -NoNewWindow -PassThru -RedirectStandardOutput $outLog -RedirectStandardError $errLog
  $proc.WaitForExit()
  if ($proc.ExitCode -ne 0 -or -not (Test-ServerRunning)) {
    throw "PostgreSQL failed to start (pg_ctl exit $($proc.ExitCode)). See $logFile / $errLog."
  }
  Write-Host "Started PostgreSQL on port $Port (log: $logFile)"
}

function Invoke-Stop {
  if (Test-LivePostmaster) {
    & (Join-Path $PgBin "pg_ctl.exe") -D $DataDir -m fast -w stop | Out-Null
    Write-Host "Stopped PostgreSQL."
  } else {
    Write-Host "PostgreSQL is not running from $DataDir."
  }
}

function Invoke-EnsureDatabase {
  $cfg = Get-DbConfig
  $env:PGPASSWORD = $cfg.Password
  $psql = Join-Path $PgBin "psql.exe"
  $exists = & $psql -h 127.0.0.1 -p $Port -U $cfg.User -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname='$($cfg.Database)'"
  $exists = ($exists | Out-String).Trim() -eq "1"
  if ($exists) {
    $encoding = (& $psql -h 127.0.0.1 -p $Port -U $cfg.User -d $cfg.Database -tAc "SHOW server_encoding" | Out-String).Trim()
    if ($encoding -ne "UTF8") {
      if (-not $Force) {
        throw "Database '$($cfg.Database)' has server encoding $encoding, not UTF8: non-ASCII text cannot be stored. Re-run with -Force to drop and recreate it (development data is lost), or fix the encoding manually."
      }
      & $psql -h 127.0.0.1 -p $Port -U $cfg.User -d postgres -q -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='$($cfg.Database)' AND pid <> pg_backend_pid()" | Out-Null
      & $psql -h 127.0.0.1 -p $Port -U $cfg.User -d postgres -q -c "DROP DATABASE `"$($cfg.Database)`"" | Out-Null
      Write-Host "Dropped database $($cfg.Database) (encoding $encoding)."
      $exists = $false
    }
  }
  if (-not $exists) {
    # template0 + explicit UTF8: template1 inherits the initdb encoding.
    & (Join-Path $PgBin "createdb.exe") -h 127.0.0.1 -p $Port -U $cfg.User -E UTF8 -T template0 $cfg.Database
    Write-Host "Created database $($cfg.Database) (encoding UTF8)"
  } else {
    Write-Host "Database $($cfg.Database) exists (encoding UTF8)."
  }
  # Windows clients default to the ANSI code page (e.g. WIN1252); app text is UTF-8.
  & $psql -h 127.0.0.1 -p $Port -U $cfg.User -d postgres -q -c "ALTER DATABASE `"$($cfg.Database)`" SET client_encoding TO 'UTF8'" | Out-Null
  Write-Host "Database client_encoding pinned to UTF8."
}

Test-PgTools
switch ($Action) {
  "status" {
    "data directory: $(if (Test-Path (Join-Path $DataDir 'PG_VERSION')) { 'present' } else { 'missing' }) ($DataDir)"
    "server:         $(if (Test-ServerRunning) { "running on port $Port" } else { 'not accepting connections' })"
  }
  "init"   { Invoke-Init }
  "start"  { Invoke-Start }
  "stop"   { Invoke-Stop }
  "ensure" {
    if (-not (Test-Path (Join-Path $DataDir "PG_VERSION"))) { Invoke-Init }
    Invoke-Start
    Invoke-EnsureDatabase
    Write-Host "Ready. Apply migrations with: bun x prisma migrate deploy"
  }
}
