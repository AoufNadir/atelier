param([string]$Destination='G:\My Drive\raqmi-matbaa',[switch]$RetryOnly)
$ErrorActionPreference='Stop'
# Google Drive may come back under another letter or as 'Mon Drive'. One match only, never a guess between two.
if(!(Test-Path -LiteralPath $Destination -PathType Container)){
 $name=Split-Path $Destination -Leaf
 $found=@(foreach($d in Get-PSDrive -PSProvider FileSystem){foreach($n in 'My Drive','Mon Drive'){$p="$($d.Root)$n\$name";if(Test-Path -LiteralPath $p -PathType Container){$p}}})
 if($found.Count -eq 1){$Destination=$found[0]}
}
$local=Join-Path $PSScriptRoot 'daily'
$log=Join-Path $PSScriptRoot 'backup.log'
function Write-BackupLog($message){"$(Get-Date -Format s) $message"|Tee-Object -FilePath $log -Append}
try {
 $today=Get-Date -Format yyyyMMdd
 $recent=Get-ChildItem -LiteralPath $local -Directory -Filter "$today*" | Where-Object { (Test-Path "$($_.FullName)\ready") -and !(Test-Path "$($_.FullName)\verified") -and $_.LastWriteTime -gt (Get-Date).AddMinutes(-90) }
 if(!$RetryOnly -and !$recent){
   Write-BackupLog 'Starting database and file backup'
   $run=& wsl.exe -d Ubuntu-24.04 -- bash /mnt/d/Nasaq-Ops/daily.sh
   if($LASTEXITCODE -ne 0){throw 'Database backup failed'}
   $set=($run|Select-Object -Last 1).Trim()
   if($set -notmatch '^\d{8}_\d{6}-nasaq_localhost$' -or !(Test-Path "$local\$set\ready")){throw 'Incomplete local set'}
   Write-BackupLog "Local $set"
 }
 $pending=@(Get-ChildItem -LiteralPath $local -Directory|Where-Object {(Test-Path "$($_.FullName)\ready") -and !(Test-Path "$($_.FullName)\verified")})
 if(!(Test-Path -LiteralPath $Destination -PathType Container)){throw 'Drive unavailable. Pending sets retained.'}
 foreach($item in $pending){
   $ok=$false
   for($i=0;$i -lt 3;$i++){
     try{
       & "$PSScriptRoot\Recover-Nasaq.ps1" -Source $item.FullName -Destination $Destination
       $ok=$true;break
     }catch{Write-BackupLog $_.Exception.Message;Start-Sleep -Seconds 5}
   }
   if(!$ok){$failed=$true;continue}
   New-Item -ItemType File "$($item.FullName)\verified"|Out-Null
   Write-BackupLog "Drive readback verified $($item.Name)"
 }
 if($pending.Count -gt 0 -and !$failed){
   & wsl.exe -d Ubuntu-24.04 -- docker exec -w /workspace/development/frappe-bench nsdaily-backup-1 bench --site nasaq.localhost execute atelier.backup_status.mark
   if($LASTEXITCODE -ne 0){Write-BackupLog 'Drive copy verified, app status could not be updated'}
 }
 if($failed){throw 'Copy or integrity check failed. Pending sets retained.'}
} catch {Write-BackupLog $_.Exception.Message;throw}
