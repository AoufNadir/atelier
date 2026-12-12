[CmdletBinding()]
param([switch]$CheckOnly)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repo = 'C:\Projects\atelier'
$distro = 'Ubuntu-24.04'
$container = 'erpdev-frappe-1'
$bench = '/workspace/development/frappe-bench'
$benchExe = '/home/frappe/.local/bin/bench'
$site = 'nasaq.localhost'
$verifiedCode = '750ed90eb6a9269086baa0a3418f2b42829d0a39'
$releaseRepository = 'https://github.com/AoufNadir/atelier.git'
$releaseRef = 'refs/heads/release/montage-750ed90'

function Invoke-AtelierGit {
    & git.exe -C $repo @args
    if ($LASTEXITCODE -ne 0) { throw "Git failed ($LASTEXITCODE): $($args -join ' ')" }
}
function Invoke-NasaqWsl {
    & wsl.exe -d $distro -- @args
    if ($LASTEXITCODE -ne 0) { throw "WSL failed ($LASTEXITCODE): $($args -join ' ')" }
}
function Invoke-NasaqBench {
    Invoke-NasaqWsl docker exec -w $bench $container $benchExe --site $site @args
}

foreach ($operation in @('MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-apply', 'rebase-merge', 'sequencer')) {
    $operationPath = (Invoke-AtelierGit rev-parse --path-format=absolute --git-path $operation).Trim()
    if (Test-Path -LiteralPath $operationPath) {
        throw "A Git operation is already in progress ($operation). Finish it before deployment."
    }
}
$changes = @(Invoke-AtelierGit status --porcelain=v1)
if ($changes.Count -gt 0) {
    $changes | Write-Host
    throw 'The local checkout contains changes.'
}
$previousCommit = (Invoke-AtelierGit rev-parse HEAD).Trim()
$inspection = (Invoke-NasaqWsl docker inspect --format '{{json .Mounts}}' $container) | ConvertFrom-Json
$mount = @($inspection | Where-Object { $_.Destination -eq "$bench/apps/atelier" })
if ($mount.Count -ne 1 -or $mount[0].Type -ne 'bind') {
    throw "Expected one bind mount at $bench/apps/atelier."
}
$source = $mount[0].Source -replace '\\', '/'
if ($source -notmatch '^(?:/mnt/c|/run/desktop/mnt/host/c|/host_mnt/c|/c|C:)/Projects/atelier/?$') {
    throw "Docker is using another checkout: $source"
}
if (-not (@(Invoke-NasaqBench list-apps) -match '^\s*atelier(?:\s|$)')) {
    throw "$site did not list Atelier among its installed apps."
}

$stamp = "$(Get-Date -Format 'yyyyMMdd-HHmmss')-$([Guid]::NewGuid().ToString('N').Substring(0, 8))"
$checkRef = "refs/atelier-release-check/$stamp"
try {
    Invoke-AtelierGit fetch --no-tags --no-write-fetch-head $releaseRepository "$($releaseRef):$checkRef"
    $release = (Invoke-AtelierGit rev-parse $checkRef).Trim()
    $releaseParent = (Invoke-AtelierGit show -s --format=%P $release).Trim()
    $releaseChanges = @(Invoke-AtelierGit diff --name-only $verifiedCode $release)
    if ($releaseParent -ne $verifiedCode -or
        $releaseChanges.Count -ne 1 -or
        $releaseChanges[0] -ne 'tools/dev/Deploy-Atelier-750ed90.ps1') {
        throw 'The GitHub branch no longer matches the verified release.'
    }
    & git.exe -C $repo merge-base --is-ancestor $previousCommit $checkRef
    $ancestryExit = $LASTEXITCODE
    if ($ancestryExit -eq 1) {
        Invoke-AtelierGit log --left-right --oneline --max-count=20 "$previousCommit...$release"
        throw 'The local history contains commits outside this release.'
    }
    if ($ancestryExit -ne 0) { throw 'Git could not check the release ancestry.' }

    Write-Host "Checkout: $repo | current: $previousCommit | release: $release"
    Write-Host "Verified site: $($site):8001 | mount: $source"
    if ($CheckOnly) {
        Write-Host 'Preflight passed. The application and database were unchanged.'
        return
    }

    $backupOnWindows = "C:\Projects\atelier-updates\backups\$stamp"
    $backupOnWsl = "/mnt/c/Projects/atelier-updates/backups/$stamp"
    New-Item -ItemType Directory -Path $backupOnWindows -Force | Out-Null
    $backupInContainer = (Invoke-NasaqWsl docker exec $container mktemp -d /tmp/nasaq-release.XXXXXX).Trim()
    $backupBranch = "backup/before-750ed90-$stamp"
    $maintenanceEnabled = $false
    $migrationStarted = $false
    try {
        Invoke-NasaqBench set-maintenance-mode on
        $maintenanceEnabled = $true
        $backupOptions = @(
            '--with-files', '--ignore-backup-conf',
            '--backup-path-db', "$backupInContainer/database.sql.gz",
            '--backup-path-files', "$backupInContainer/files.tar",
            '--backup-path-private-files', "$backupInContainer/private-files.tar",
            '--backup-path-conf', "$backupInContainer/site-config.json"
        )
        Invoke-NasaqBench backup @backupOptions
        Invoke-NasaqWsl docker cp "$($container):$backupInContainer/." "$backupOnWsl/"
        $backupFiles = @('database.sql.gz', 'files.tar', 'private-files.tar', 'site-config.json')
        foreach ($name in $backupFiles) {
            $file = Get-Item -LiteralPath (Join-Path $backupOnWindows $name)
            if ($file.Length -eq 0) { throw "Backup file is empty: $name" }
        }
        Invoke-NasaqWsl gzip -t "$backupOnWsl/database.sql.gz"
        Invoke-NasaqWsl tar -tf "$backupOnWsl/files.tar" | Out-Null
        Invoke-NasaqWsl tar -tf "$backupOnWsl/private-files.tar" | Out-Null
        Get-Content -Raw -LiteralPath (Join-Path $backupOnWindows 'site-config.json') | ConvertFrom-Json | Out-Null
        Invoke-AtelierGit branch $backupBranch $previousCommit
        @("Previous commit: $previousCommit", "Backup branch: $backupBranch", "Target commit: $release") |
            Set-Content -Encoding ASCII -LiteralPath (Join-Path $backupOnWindows 'release.txt')
        Write-Host "Verified backup: $backupOnWindows"
        Write-Host "Backup branch: $backupBranch"

        $currentCommit = (Invoke-AtelierGit rev-parse HEAD).Trim()
        if ($currentCommit -ne $previousCommit -or @(Invoke-AtelierGit status --porcelain=v1).Count -ne 0) {
            throw 'The checkout changed while the backup was running.'
        }
        Invoke-AtelierGit merge --ff-only $release
        $migrationStarted = $true
        Invoke-NasaqBench migrate
        Invoke-NasaqWsl bash /mnt/c/Projects/atelier/tools/dev/restart_nasaq_web.sh
        Invoke-NasaqBench set-maintenance-mode off
        $maintenanceEnabled = $false
    }
    catch {
        if ($maintenanceEnabled -and -not $migrationStarted) {
            try { Invoke-NasaqBench set-maintenance-mode off }
            catch { Write-Warning 'Could not disable maintenance mode. Migration never started.' }
        }
        elseif ($maintenanceEnabled) {
            Write-Warning 'Maintenance mode remains active. Keep the backup and inspect the error.'
        }
        throw
    }

    $baseUrl = 'http://127.0.0.1:8001'
    $hostHeader = "Host: $site"
    $download = Join-Path $backupOnWindows 'asset-check.tmp'
    $asset = "atelier/montage.js"
    $localHash = (Get-FileHash -LiteralPath (Join-Path $repo "atelier/public/$asset") -Algorithm SHA256).Hash
    $served = $false
    try {
        for ($attempt = 1; $attempt -le 15; $attempt++) {
            & curl.exe --noproxy '*' --silent --fail --max-time 4 --header $hostHeader --output $download "$baseUrl/assets/atelier/$($asset)?release=$release"
            if ($LASTEXITCODE -eq 0 -and (Get-FileHash -LiteralPath $download -Algorithm SHA256).Hash -eq $localHash) {
                & curl.exe --noproxy '*' --silent --fail --max-time 4 --header $hostHeader --output NUL "$baseUrl/atelier-login"
                if ($LASTEXITCODE -eq 0) {
                    $served = $true
                    break
                }
            }
            Start-Sleep -Seconds 2
        }
    }
    finally {
        if (Test-Path -LiteralPath $download) { Remove-Item -LiteralPath $download }
    }
    if (-not $served) {
        throw "Migration finished, but HTTP verification failed on port 8001. Backup: $backupOnWindows"
    }
    Write-Host "Deployment verified: $release"
    Write-Host "Open http://$($site):8001/atelier-login"
}
finally {
    Invoke-AtelierGit update-ref -d $checkRef
}
