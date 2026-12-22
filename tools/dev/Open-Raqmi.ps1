# «Touche Print» on the desktop: opens the real site (nasaq.localhost:8001), starting it first when it is not running.
$ErrorActionPreference = 'Stop'
$url = 'http://nasaq.localhost:8001/atelier'
function Test-Up {
    try { Invoke-WebRequest -Uri 'http://127.0.0.1:8001/atelier-login' -Headers @{Host='nasaq.localhost:8001'} -TimeoutSec 3 -UseBasicParsing | Out-Null; return $true } catch { return $false }
}
if (-not (Test-Up)) {
    Write-Host 'تشغيل Touche Print… (دقيقة تقريبًا)'
    & (Join-Path $PSScriptRoot 'Start-Nasaq.ps1')
    for ($i = 0; $i -lt 30 -and -not (Test-Up); $i++) { Start-Sleep -Seconds 2 }
}
Start-Process $url
