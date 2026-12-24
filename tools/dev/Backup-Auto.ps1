# Daily backup for a computer prepared by bootstrap_nasaq.sh: makes a set in ..\Nasaq-Backups,
# copies every set not yet uploaded to Google Drive and checks each file by SHA256.
# Nothing is deleted, locally or on Drive. Log: ..\Nasaq-Backups\backup.log
param([string]$Destination)
$ErrorActionPreference = 'Stop'
$repo = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$local = Join-Path (Split-Path $repo -Parent) 'Nasaq-Backups'
New-Item -ItemType Directory -Force -Path $local | Out-Null
$log = Join-Path $local 'backup.log'
function Log($message) { "$(Get-Date -Format s) $message" | Tee-Object -FilePath $log -Append }
. (Join-Path $PSScriptRoot 'Nasaq-Common.ps1')
if (-not $Destination) {
    $Destination = 'G:\My Drive\raqmi-backups', 'G:\Mon Drive\raqmi-backups' | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
}
$failed = $false
try {
    Log 'Backup started'
    # Docker writes progress to the error stream; only the exit code says whether it failed.
    $ErrorActionPreference = 'Continue'
    $output = & wsl.exe -d $NasaqDistro -- bash "$NasaqTools/backup_dev.sh"
    $code = $LASTEXITCODE
    $ErrorActionPreference = 'Stop'
    if ($code -ne 0) { throw 'Database backup failed' }
    Log "Local $(($output | Select-Object -Last 1).Trim())"
} catch { Log $_.Exception.Message; $failed = $true }

if (-not $Destination -or -not (Test-Path -LiteralPath $Destination -PathType Container)) {
    Log 'Google Drive folder not found. Sets stay local and will be uploaded next time.'
    & wsl.exe -d $NasaqDistro -- bash "$NasaqTools/mark_backup.sh" local
    exit 1
}
$pending = @(Get-ChildItem -LiteralPath $local -Directory | Where-Object {
    (Test-Path (Join-Path $_.FullName 'ready')) -and -not (Test-Path (Join-Path $_.FullName 'uploaded'))
})
foreach ($set in $pending) {
    try {
        $to = Join-Path $Destination $set.Name
        New-Item -ItemType Directory -Force -Path $to | Out-Null
        foreach ($file in Get-ChildItem -LiteralPath $set.FullName -File | Where-Object { $_.Name -ne 'ready' }) {
            $copy = Join-Path $to $file.Name
            if (-not (Test-Path -LiteralPath $copy)) { Copy-Item -LiteralPath $file.FullName -Destination $copy }
            if ((Get-FileHash -LiteralPath $copy).Hash -ne (Get-FileHash -LiteralPath $file.FullName).Hash) { throw "Copy differs: $($file.Name)" }
        }
        New-Item -ItemType File -Force -Path (Join-Path $set.FullName 'uploaded') | Out-Null
        Log "Copied to Drive $($set.Name)"
    } catch { Log $_.Exception.Message; $failed = $true }
}
$result = if ($failed) { 'local' } else { 'drive' }
& wsl.exe -d $NasaqDistro -- bash "$NasaqTools/mark_backup.sh" $result
if ($failed) { exit 1 }
Log 'OK'
