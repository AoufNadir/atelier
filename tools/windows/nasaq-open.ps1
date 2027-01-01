# Opens a project folder from the app: nasaq://open/?p=<folder>
# Only folders under the two workshop roots (D:\نسق and D:\Touche Print 2027) are opened; anything else is ignored.
param([string]$Url)

$root = 'D:\' + [char]0x0646 + [char]0x0633 + [char]0x0642
$i = $Url.IndexOf('?p=')
if ($i -lt 0) { exit 1 }
$path = [uri]::UnescapeDataString($Url.Substring($i + 3)).TrimEnd('/').Replace('/', '\')

try { $full = [System.IO.Path]::GetFullPath($path) } catch { exit 2 }
$production = 'D:\Touche Print 2027'
# Production folders: only one that exists, and no link on the way that could lead elsewhere.
if ($full.StartsWith($production + '\', [StringComparison]::OrdinalIgnoreCase)) {
    $root = $production
    if (-not (Test-Path -LiteralPath $full -PathType Container)) { exit 2 }
    $cursor = $full
    while ($cursor.Length -ge $root.Length) {
        if ((Get-Item -LiteralPath $cursor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { exit 2 }
        $cursor = Split-Path -Parent $cursor
    }
}
if (-not $full.StartsWith($root + '\', [StringComparison]::OrdinalIgnoreCase) -and $full -ne $root) { exit 2 }

# A card folder may not exist yet: open the nearest existing parent instead.
while ($full.Length -gt $root.Length -and -not (Test-Path -LiteralPath $full -PathType Container)) {
    $full = Split-Path -Parent $full
}
if (Test-Path -LiteralPath $full -PathType Container) {
    Start-Process -FilePath explorer.exe -ArgumentList ('"' + $full + '"')
}
