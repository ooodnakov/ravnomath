param(
    [switch]$WithStartup
)

$ErrorActionPreference = "Stop"

$scriptDir = $PSScriptRoot
$repoRoot = (Resolve-Path (Join-Path $scriptDir "..\..")).Path
$launchVbs = Join-Path $scriptDir "launch-tray.vbs"
$iconFile = Join-Path $scriptDir "anymath-ocr.ico"
$programsDir = [Environment]::GetFolderPath("Programs")
$startMenuLnk = Join-Path $programsDir "AnyMath OCR.lnk"

$ws = New-Object -ComObject WScript.Shell
$sc = $ws.CreateShortcut($startMenuLnk)
$sc.TargetPath = "wscript.exe"
$sc.Arguments = "`"$launchVbs`""
$sc.WorkingDirectory = $repoRoot
if (Test-Path $iconFile) {
    $sc.IconLocation = $iconFile
}
$sc.Description = "AnyMath OCR — локальное распознавание домашних работ (иконка в трее)"
$sc.Save()
Write-Output "Start Menu shortcut created: $startMenuLnk"

if ($WithStartup) {
    $startupLnk = Join-Path ([Environment]::GetFolderPath("Startup")) "AnyMath OCR.lnk"
    $sc2 = $ws.CreateShortcut($startupLnk)
    $sc2.TargetPath = "wscript.exe"
    $sc2.Arguments = "`"$launchVbs`""
    $sc2.WorkingDirectory = $repoRoot
    if (Test-Path $iconFile) {
        $sc2.IconLocation = $iconFile
    }
    $sc2.Description = "AnyMath OCR — локальное распознавание домашних работ (автозапуск)"
    $sc2.Save()
    Write-Output "Startup shortcut created: $startupLnk"
}
