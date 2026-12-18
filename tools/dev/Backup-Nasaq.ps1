param([Parameter(Mandatory=$true)][string]$Destination,[switch]$RetryOnly)
$ErrorActionPreference='Stop'
& 'D:\Nasaq-Ops\Backup-Nasaq.ps1' -Destination $Destination -RetryOnly:$RetryOnly
