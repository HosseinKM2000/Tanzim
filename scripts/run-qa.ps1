[CmdletBinding()]
param([switch]$VerifyOnly)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$qaEnvPath = Join-Path $root '.qa-taxonomy-runtime\postgres.env'
$passwordsPath = Join-Path $root '.qa-taxonomy-runtime\passwords.local.json'
$handoffPath = Join-Path $root 'docs\qa-readiness\.qa-accounts-login.local.md'
$containerName = 'tanzim-taxonomy-qa-pg'
$databaseName = 'tanzim_qa_taxonomy_v2'
$confirmTarget = "qa:$databaseName"

function Read-KeyValueFile([string]$path) {
    $values = @{}
    foreach ($line in [IO.File]::ReadAllLines($path)) {
        if ($line -match '^\s*([^#=\s]+)\s*=\s*(.*?)\s*$') {
            $values[$Matches[1]] = $Matches[2].Trim('"', "'")
        }
    }
    return $values
}

function Invoke-Native([string]$File, [string[]]$Arguments) {
    $previousPreference = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        $output = & $File @Arguments
        $exitCode = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previousPreference
    }
    return @{ Output = @($output); ExitCode = $exitCode }
}

function Invoke-Checked([string]$File, [string[]]$Arguments, [string]$Failure) {
    $result = Invoke-Native $File $Arguments
    if ($result.ExitCode -ne 0) { throw $Failure }
    $result.Output
}

function Test-LocalPort([int]$port) {
    $client = [Net.Sockets.TcpClient]::new()
    try {
        $connection = $client.ConnectAsync('127.0.0.1', $port)
        return $connection.Wait(500) -and $client.Connected
    } catch {
        return $false
    } finally {
        $client.Dispose()
    }
}

function Test-RunningQaStack {
    try {
        $module = (Invoke-WebRequest -Uri 'http://localhost:5174/src/shared/api/client.ts' -UseBasicParsing -TimeoutSec 5).Content
        if ($module -notmatch '"VITE_API_URL"\s*:\s*"/api"' -or
            $module -notmatch '"VITE_DEV_API_PROXY_TARGET"\s*:\s*"http://127\.0\.0\.1:8021"') {
            return $false
        }
        $backend = Invoke-RestMethod -Uri 'http://127.0.0.1:8021/api/health' -TimeoutSec 5
        $frontend = Invoke-RestMethod -Uri 'http://localhost:5174/api/health' -TimeoutSec 5
        return $backend.status -eq 'ok' -and $backend.database -eq 'connected' -and
            $frontend.status -eq 'ok' -and $frontend.database -eq 'connected' -and
            $frontend.schema_version -eq $backend.schema_version
    } catch {
        return $false
    }
}

foreach ($required in @($qaEnvPath, $passwordsPath, $handoffPath)) {
    if (-not (Test-Path -LiteralPath $required -PathType Leaf)) {
        throw "Required local QA file is missing: $required"
    }
}

$pg = Read-KeyValueFile $qaEnvPath
if ($pg.POSTGRES_DB -ne $databaseName -or -not $pg.POSTGRES_USER -or -not $pg.POSTGRES_PASSWORD) {
    throw 'QA PostgreSQL settings do not match the allowlisted target; no connection was attempted.'
}

$handoff = [IO.File]::ReadAllText($handoffPath, [Text.Encoding]::UTF8)
$adminUsername = 'HosseinKM2000'
$adminPassword = $null
$qaProbeUsername = 'qa-gate7-tax-auto-owner'
$qaProbePassword = $null
foreach ($section in ($handoff -split '(?m)^##\s+')) {
    $fields = [regex]::Matches($section, '(?m)^-\s*[^:\r\n]+:\s*`([^`]+)`\s*$')
    if ($fields.Count -ge 2 -and $fields[0].Groups[1].Value -eq $adminUsername) {
        $adminPassword = $fields[1].Groups[1].Value
    }
    if ($fields.Count -ge 2 -and $fields[0].Groups[1].Value -eq $qaProbeUsername) {
        $qaProbePassword = $fields[1].Groups[1].Value
    }
}
if (-not $adminPassword -or -not $qaProbePassword) {
    throw 'Required QA credentials were not found in the local handoff; no password was generated or printed.'
}

function Test-RunningQaBackend {
    try {
        $health = Invoke-RestMethod -Uri 'http://127.0.0.1:8021/api/health' -TimeoutSec 5
        if ($health.status -ne 'ok' -or $health.database -ne 'connected') { return $false }
        $body = @{
            username = $qaProbeUsername
            password = $qaProbePassword
            device_fingerprint = 'qa-launcher-local-probe'
        } | ConvertTo-Json -Compress
        $response = Invoke-WebRequest -Uri 'http://127.0.0.1:8021/api/auth/login' -Method Post -ContentType 'application/json' -Body $body -UseBasicParsing -TimeoutSec 5
        return $response.StatusCode -eq 200
    } catch {
        return $false
    }
}

$docker = (Get-Command docker.exe -ErrorAction Stop).Source
$inspection = Invoke-Native $docker @('container', 'inspect', $containerName, '--format', '{{.State.Status}}')
if ($inspection.ExitCode -eq 0) {
    $containerState = ($inspection.Output -join '').Trim()
    Invoke-Checked $docker @('update', '--restart', 'unless-stopped', $containerName) 'Could not set the QA PostgreSQL restart policy.' | Out-Null
    if ($containerState -ne 'running') {
        Invoke-Checked $docker @('start', $containerName) 'Could not start the QA PostgreSQL container.' | Out-Null
    }
} else {
    Invoke-Checked $docker @(
        'compose', '--env-file', $qaEnvPath, '-f', (Join-Path $root 'docker-compose.qa.yml'),
        'up', '-d', '--wait', '--wait-timeout', '60', 'qa-postgres'
    ) 'Could not create or start QA PostgreSQL.' | Out-Null
}

$ready = $false
for ($attempt = 0; $attempt -lt 30; $attempt++) {
    & $docker exec $containerName pg_isready -U $pg.POSTGRES_USER -d $databaseName 2>$null | Out-Null
    if ($LASTEXITCODE -eq 0) { $ready = $true; break }
    Start-Sleep -Seconds 2
}
if (-not $ready) { throw 'QA PostgreSQL did not become ready before timeout.' }

$encodedUser = [Uri]::EscapeDataString($pg.POSTGRES_USER)
$encodedPassword = [Uri]::EscapeDataString($pg.POSTGRES_PASSWORD)
$env:ENVIRONMENT = 'qa'
$env:DATABASE_URL = "postgresql+psycopg://${encodedUser}:${encodedPassword}@127.0.0.1:55432/$databaseName"
$env:QA_DATABASE_ALLOWLIST = $databaseName
$env:MEDIA_STORAGE_DIR = Join-Path $root '.qa-taxonomy-runtime\media-qa-taxonomy-v2'
$env:REFERENCE_ASSET_STORAGE_DIR = Join-Path $root '.qa-taxonomy-runtime\reference-qa-taxonomy-v2'
$env:TAXONOMY_ADOPTION_ENABLED = 'true'
$env:QA_PROPOSED_TAXONOMY_ENABLED = 'true'
$env:TAXONOMY_VERSION_OVERRIDE = 'scb-2026-11-20-v2-proposed-qa'
$env:QA_SEED_PASSWORDS_FILE = $passwordsPath
$env:SYSTEM_ADMIN_PASSWORD = $adminPassword
$env:TANZIM_BACKEND_PORT = '8021'
$env:TANZIM_FRONTEND_PORT = '5174'
$env:TANZIM_FRONTEND_STRICT_PORT = 'true'
$env:VITE_API_URL = '/api'
$env:VITE_DEV_API_PROXY_TARGET = 'http://127.0.0.1:8021'

$python = Join-Path $root 'backend\.venv\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $python -PathType Leaf)) {
    $python = Join-Path $root '.venv\Scripts\python.exe'
}
if (-not (Test-Path -LiteralPath $python -PathType Leaf)) {
    throw 'Project Python environment was not found in backend\.venv or .venv. Install backend dependencies first.'
}

Push-Location (Join-Path $root 'backend')
try {
    Invoke-Checked $python @('-m', 'alembic', 'upgrade', 'head') 'Could not upgrade the QA database schema.'

    $countResult = Invoke-Native $python @('-m', 'app.qa.cli', 'counts', '--confirm', $confirmTarget)
    if ($countResult.ExitCode -ne 0) { throw 'Could not count QA data.' }
    $counts = ($countResult.Output -join "`n") | ConvertFrom-Json
    $qaUsers = [int]$counts.result.users
    if ($qaUsers -eq 0) {
        Invoke-Checked $python @(
            '-m', 'app.qa.cli', 'seed', '--profile', 'five_sector',
            '--passwords-file', $passwordsPath, '--confirm', $confirmTarget
        ) 'Initial QA data setup failed.'
    } elseif ($qaUsers -ne 5) {
        throw "Unexpected number of QA test accounts ($qaUsers). Seeding stopped to prevent overwriting data."
    }

    Invoke-Checked $python @('-m', 'app.bootstrap_admin', '--username', $adminUsername) 'QA administrator check failed.'
    Invoke-Checked $python @(
        '-m', 'app.qa.verify_accounts', '--handoff', '..\docs\qa-readiness\.qa-accounts-login.local.md'
    ) 'Local QA account credentials did not verify.'

    $auditResult = Invoke-Native $python @('-m', 'app.qa.cli', 'audit', '--confirm', $confirmTarget)
    if ($auditResult.ExitCode -ne 0) { throw 'QA data audit failed.' }
    $audit = ($auditResult.Output -join "`n") | ConvertFrom-Json
    if ($audit.result.status -ne 'PASS') { throw 'QA data audit did not return PASS.' }
    $auditResult.Output | Write-Output
} finally {
    Pop-Location
}

if ($VerifyOnly) {
    Write-Output 'QA is ready. Run run-qa.bat without options to start the application UI.'
    exit 0
}

$frontendBusy = Test-LocalPort 5174
$backendBusy = Test-LocalPort 8021
if ($frontendBusy -or $backendBusy) {
    if ($frontendBusy -and $backendBusy -and (Test-RunningQaStack) -and (Test-RunningQaBackend)) {
        Write-Output 'The verified QA frontend and backend are already running at http://localhost:5174/auth/login.'
        exit 0
    }
    if (-not $frontendBusy -and $backendBusy -and (Test-RunningQaBackend)) {
        Write-Output 'The verified QA backend is already running. Starting only the QA frontend at http://localhost:5174/auth/login.'
        Push-Location $root
        try {
            & npm.cmd run dev
            exit $LASTEXITCODE
        } finally {
            Pop-Location
        }
    }
    throw 'Port 5174 or 8021 is occupied by a different or incomplete stack. Stop that local process and rerun the QA launcher; no process was replaced.'
}

Write-Output 'Starting local QA from its persistent volume. Press Ctrl+C to stop the app services; data is retained.'
Write-Output 'Frontend: http://localhost:5174/auth/login'
Write-Output 'Backend:  http://127.0.0.1:8021/api'
Push-Location $root
try {
    node scripts/dev-runner.mjs
} finally {
    Pop-Location
}
