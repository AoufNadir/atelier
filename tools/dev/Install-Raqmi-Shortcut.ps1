# Desktop shortcut «رقمي» with the app's icon. It runs Open-Raqmi.ps1: starts the real site if needed and opens
# http://nasaq.localhost:8001/atelier (never development.localhost).
#
#   powershell -ExecutionPolicy Bypass -File .\tools\dev\Install-Raqmi-Shortcut.ps1
#
# Run again at any time: the shortcut is rewritten. Shortcuts made by the earlier version of this script
# («رقمي - …», pointing at Nasaq*.bat) are removed; the .bat files stay where they are (hidden by that version:
# attrib -h "$env:USERPROFILE\Desktop\Nasaq*.bat" shows them again).
$ErrorActionPreference = 'Stop'
$icon = Join-Path $PSScriptRoot 'raqmi.ico'
$open = Join-Path $PSScriptRoot 'Open-Raqmi.ps1'
foreach ($f in @($icon, $open)) { if (-not (Test-Path $f)) { throw "الملف غير موجود: $f" } }
$desktop = [Environment]::GetFolderPath('Desktop')
$shell = New-Object -ComObject WScript.Shell
$app = 'رقمي'

Get-ChildItem -Path $desktop -Filter "$app - *.lnk" -File -ErrorAction SilentlyContinue | ForEach-Object { Remove-Item $_.FullName; Write-Host "حُذف: $($_.Name)" }
$path = Join-Path $desktop "$app.lnk"
$lnk = $shell.CreateShortcut($path)
$lnk.TargetPath = 'powershell.exe'
$lnk.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Minimized -File `"$open`""
$lnk.WorkingDirectory = $PSScriptRoot
$lnk.IconLocation = "$icon,0"
$lnk.Description = 'رقمي — nasaq.localhost:8001'
$lnk.WindowStyle = 7
$lnk.Save()
Write-Host "تم: $path  ←  http://nasaq.localhost:8001/atelier"
Write-Host 'إن بقيت الأيقونة القديمة ظاهرة: اضغط F5 على سطح المكتب.'
