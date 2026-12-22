# Desktop shortcut «Touche Print» with the app's icon. It runs Open-Raqmi.ps1: starts the real site if needed and opens
# http://nasaq.localhost:8001/atelier (never development.localhost).
#
#   powershell -ExecutionPolicy Bypass -File .\tools\dev\Install-Raqmi-Shortcut.ps1
#
$ErrorActionPreference = 'Stop'
$icon = Join-Path $PSScriptRoot 'touche-print.ico'
$open = Join-Path $PSScriptRoot 'Open-Raqmi.ps1'
foreach ($f in @($icon, $open)) { if (-not (Test-Path $f)) { throw "الملف غير موجود: $f" } }
$desktop = [Environment]::GetFolderPath('Desktop')
$shell = New-Object -ComObject WScript.Shell
$app = 'Touche Print'

$path = Join-Path $desktop "$app.lnk"
$lnk = $shell.CreateShortcut($path)
$lnk.TargetPath = 'powershell.exe'
$lnk.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Minimized -File `"$open`""
$lnk.WorkingDirectory = $PSScriptRoot
$lnk.IconLocation = "$icon,0"
$lnk.Description = 'Touche Print — nasaq.localhost:8001'
$lnk.WindowStyle = 7
$lnk.Save()
Write-Host "تم: $path  ←  http://nasaq.localhost:8001/atelier"
Write-Host 'إن بقيت الأيقونة القديمة ظاهرة: اضغط F5 على سطح المكتب.'
