param([Parameter(Mandatory=$true)][string]$Source,[Parameter(Mandatory=$true)][string]$Destination)
$ErrorActionPreference='Stop'
$src=Get-Item -LiteralPath $Source
if(!$src.PSIsContainer -or $src.Name -notmatch '^\d{8}_\d{6}-nasaq_localhost$'){throw 'Unexpected source'}
if(!(Test-Path -LiteralPath $Destination -PathType Container)){throw 'Destination unavailable'}
$to=Join-Path $Destination $src.Name
$manifest=foreach($suffix in 'database.sql.gz','files.tar','private-files.tar','site_config_backup.json'){
 $file=Get-Item -LiteralPath (Join-Path $src.FullName "$($src.Name)-$suffix")
 if(!$file.Length){throw "Empty $suffix"}
 [pscustomobject]@{Name=$file.Name;Hash=(Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash;Length=$file.Length}
}
if(!(Test-Path -LiteralPath $to)){New-Item -ItemType Directory -Path $to|Out-Null}
foreach($row in $manifest){
 $f=Join-Path $to $row.Name
 if(!(Test-Path -LiteralPath $f)){[IO.File]::Copy((Join-Path $src.FullName $row.Name),$f,$false)}
 if((Get-FileHash -LiteralPath $f -Algorithm SHA256).Hash -ne $row.Hash){throw "Conflict. Preserved both copies for $($row.Name)"}
}
Write-Output "Verified all 4 files in $to"
