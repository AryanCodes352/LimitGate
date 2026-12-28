param(
    [string]$Distro,
    [switch]$Offline
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Push-Location $root
try {
    if (-not (Test-Path 'package-lock.json')) { throw 'Expected the LimitGate lockfile.' }
    $pgCtl = Join-Path $root '.local/postgres/native/bin/pg_ctl.exe'
    $pgData = Join-Path $root '.local/postgres/data'
    if (-not (Test-Path $pgCtl) -or -not (Test-Path (Join-Path $pgData 'PG_VERSION'))) {
        throw 'Existing isolated LimitGate PostgreSQL is missing. Refusing to initialize or reuse another database.'
    }
    # Test access to the selected distro without installing anything or changing permissions.
    $wslArgs = @()
    if ($Distro) { $wslArgs += @('-d', $Distro) }
    & wsl.exe @wslArgs --exec true
    if ($LASTEXITCODE -ne 0) { throw 'WSL distribution is unavailable or access is denied.' }
    $redisSetup = (Get-Content (Join-Path $PSScriptRoot 'start-redis-wsl.sh') -Raw).Replace("`r", '')
    ($redisSetup + "`n# End of input") | & wsl.exe @wslArgs --exec bash -s
    if ($LASTEXITCODE -ne 0) { throw 'Dedicated WSL Redis setup or PING failed.' }

    # Initialize only this workspace, without committing or publishing.
    if (-not (Test-Path '.git')) {
        & git init -b main
        if ($LASTEXITCODE -ne 0) { throw 'Git initialization failed. Do not change security settings; use an authorized terminal.' }
    }
    & git status --short
    if ($LASTEXITCODE -ne 0) { throw 'Git repository verification failed.' }

    $npmArgs = @('ci', '--no-audit', '--no-fund')
    if ($Offline) { $npmArgs += @('--offline', '--cache', (Join-Path $root '.local/npm-cache')) }
    & npm @npmArgs
    if ($LASTEXITCODE -ne 0) { throw 'Standard npm workspace installation failed.' }
    # Reuse the exact isolated PostgreSQL cluster already verified, not another running server.
    & $pgCtl -D $pgData status
    if ($LASTEXITCODE -ne 0) {
        & $pgCtl -D $pgData -l (Join-Path $root '.local/postgres/server.log') -o '-p 55432 -h 127.0.0.1' -w start
        if ($LASTEXITCODE -ne 0) { throw 'Could not start the existing LimitGate PostgreSQL cluster.' }
    }
    $engine = Join-Path $root '.local/schema-engine.exe'
    if (Test-Path $engine) { $env:PRISMA_SCHEMA_ENGINE_BINARY = $engine }
    if (-not (Test-Path '.env')) { Copy-Item -LiteralPath '.env.example' -Destination '.env' }
    foreach ($task in @('db:validate', 'db:generate', 'db:migrate', 'verify:connectivity', 'lint', 'typecheck', 'test')) {
        & npm run $task
        if ($LASTEXITCODE -ne 0) { throw "Verification failed: $task" }
    }
    Write-Host 'Milestone 1 verification passed. No deployment or publishing performed.'
} finally {
    Pop-Location
}
