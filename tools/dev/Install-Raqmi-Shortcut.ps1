# Desktop shortcuts for «رقمي» with the app's icon (raqmi.ico), in place of the plain .bat icons.
#
#   .\tools\dev\Install-Raqmi-Shortcut.ps1
#
# For every Nasaq*.bat on the desktop: a shortcut beside it with the same job and the app's icon
# («Nasaq.bat» → «رقمي», «Nasaq-xyz.bat» → «رقمي - xyz»), and the .bat itself is hidden (not moved, not deleted).
# With no .bat on the desktop: one «رقمي» shortcut that runs Start-Nasaq.ps1.
# Run again at any time: shortcuts are rewritten, nothing else changes.
# To undo: delete the shortcuts, then  attrib -h "$env:USERPROFILE\Desktop\Nasaq*.bat"
$ErrorActionPreference = 'Stop'
$icon = Join-Path $PSScriptRoot 'raqmi.ico'
if (-not (Test-Path $icon)) { throw "الأيقونة غير موجودة: $icon" }
$desktop = [Environment]::GetFolderPath('Desktop')
$shell = New-Object -ComObject WScript.Shell
$app = 'رقمي'

function New-Shortcut($name, $target, $arguments, $workdir) {
    $path = Join-Path $desktop "$name.lnk"
    $lnk = $shell.CreateShortcut($path)
    $lnk.TargetPath = $target
    $lnk.Arguments = $arguments
    $lnk.WorkingDirectory = $workdir
    $lnk.IconLocation = "$icon,0"
    $lnk.Description = $name
    $lnk.Save()
    Write-Host "تم: $path"
}

$bats = @(Get-ChildItem -Path $desktop -Filter 'Nasaq*.bat' -File -Force -ErrorAction SilentlyContinue)
if ($bats.Count -eq 0) {
    $start = Join-Path $PSScriptRoot 'Start-Nasaq.ps1'
    New-Shortcut $app 'powershell.exe' "-NoProfile -ExecutionPolicy Bypass -WindowStyle Minimized -File `"$start`"" (Split-Path $PSScriptRoot -Parent | Split-Path -Parent)
} else {
    foreach ($b in $bats) {
        $rest = $b.BaseName -replace '^Nasaq[-_ ]?', ''
        $name = if ($rest) { "$app - $rest" } else { $app }
        New-Shortcut $name $b.FullName '' $b.DirectoryName
        $b.Attributes = $b.Attributes -bor [IO.FileAttributes]::Hidden
        Write-Host "أُخفي: $($b.Name)"
    }
}
Write-Host 'إن بقيت الأيقونة القديمة ظاهرة: اضغط F5 على سطح المكتب.'
