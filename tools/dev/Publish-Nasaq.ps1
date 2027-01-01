param([switch]$CheckOnly)
$ErrorActionPreference='Stop'
$root=(Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$active=(& wsl.exe -d Ubuntu-24.04 -- docker inspect nsdrive-frappe-1 --format '{{.State.Running}}')
if($LASTEXITCODE -ne 0 -or "$active".Trim() -ne 'true'){throw 'D is not active yet. Wait for the next Windows restart and login.'}
$old=(& wsl.exe -d Ubuntu-24.04 -- docker inspect erpdev-frappe-1 --format '{{.State.Running}}')
if("$old".Trim() -eq 'true'){throw 'The previous container is running. No changes made.'}
$source=(& wsl.exe -d Ubuntu-24.04 -- docker inspect nsdrive-frappe-1 --format '{{range .Mounts}}{{println .Source .Destination}}{{end}}')
if($root -ne 'D:\Projects\atelier' -or $LASTEXITCODE -ne 0 -or !($source -match '^/mnt/d/Projects/atelier /workspace/development/frappe-bench/apps/atelier$')){throw 'Wrong runtime mount'}
& node --check "$root\atelier\public\atelier\app.js"
if($LASTEXITCODE){throw 'JavaScript check failed'}
if(!$CheckOnly){
 $Destination='G:\My Drive\raqmi-matbaa'
 # Google Drive may come back under another letter or as 'Mon Drive'. One match only, never a guess between two.
 if(!(Test-Path -LiteralPath $Destination -PathType Container)){
  $name=Split-Path $Destination -Leaf
  $found=@(foreach($d in Get-PSDrive -PSProvider FileSystem){foreach($n in 'My Drive','Mon Drive'){$p="$($d.Root)$n\$name";if(Test-Path -LiteralPath $p -PathType Container){$p}}})
  if($found.Count -eq 1){$Destination=$found[0]}
 }
 & powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$PSScriptRoot\Backup-Nasaq.ps1" -Destination $Destination
 if($LASTEXITCODE){throw 'Backup not verified. Restart skipped.'}
 & wsl.exe -d Ubuntu-24.04 -- bash /mnt/d/Projects/atelier/tools/dev/restart_nasaq_web.sh
 if($LASTEXITCODE){throw 'Web restart failed'}
 Start-Sleep -Seconds 6
}
foreach($p in 'atelier-login','assets/atelier/atelier/app.js','assets/atelier/atelier/controls.css'){
 $response=Invoke-WebRequest -UseBasicParsing -TimeoutSec 30 -Headers @{Host='nasaq.localhost:8001'} -Uri "http://127.0.0.1:8001/$p"
 if($response.StatusCode -ne 200){throw "Failed $p"}
 if($p.StartsWith('assets/')){
  $response.RawContentStream.Position=0
  if((Get-FileHash -InputStream $response.RawContentStream).Hash -ne (Get-FileHash (Join-Path $root ($p.Replace('assets/atelier/','atelier/public/')))).Hash){throw "Asset mismatch $p"}
 }
 Write-Output "Verified $p"
}
