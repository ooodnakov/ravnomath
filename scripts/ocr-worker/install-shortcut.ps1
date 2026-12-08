param(
    [switch]$WithStartup
)

$ErrorActionPreference = "Stop"

$scriptDir    = $PSScriptRoot
$repoRoot     = (Resolve-Path (Join-Path $scriptDir "..\..")).Path
$trayCs       = Join-Path $scriptDir "AnyMathOcrTray.cs"
$trayExe      = Join-Path $scriptDir "AnyMathOcrTray.exe"
$launchVbs    = Join-Path $scriptDir "launch-tray.vbs"
$iconFile     = Join-Path $scriptDir "anymath-ocr.ico"
$programsDir  = [Environment]::GetFolderPath("Programs")
$startMenuLnk = Join-Path $programsDir "AnyMath OCR.lnk"

# Build standalone native WinForms tray EXE so Windows 11 gives AnyMath OCR its own
# NotifyIcon identity instead of colliding with other powershell.exe tray scripts.
$useNativeExe = $false
$csc = Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if ((Test-Path $trayCs) -and (Test-Path $csc)) {
    $cscArgs = @(
        "/nologo",
        "/target:winexe",
        "/optimize+",
        "/utf8output",
        "/r:System.Windows.Forms.dll",
        "/r:System.Drawing.dll",
        "/r:System.Web.Extensions.dll",
        "/r:Microsoft.CSharp.dll",
        "/out:$trayExe"
    )
    if (Test-Path $iconFile) {
        $cscArgs += "/win32icon:$iconFile"
    }
    $cscArgs += $trayCs
    & $csc @cscArgs
    if ($LASTEXITCODE -eq 0 -and (Test-Path $trayExe)) {
        $useNativeExe = $true
        Write-Output "Built native tray executable: $trayExe"
    } else {
        Write-Warning "csc.exe build failed (code $LASTEXITCODE); falling back to launch-tray.vbs"
    }
}

function Write-TrayShortcut([string]$lnkPath, [string]$desc) {
    $ws = New-Object -ComObject WScript.Shell
    $sc = $ws.CreateShortcut($lnkPath)
    if ($useNativeExe) {
        $sc.TargetPath = $trayExe
        $sc.Arguments = ""
    } else {
        $sc.TargetPath = "wscript.exe"
        $sc.Arguments = "`"$launchVbs`""
    }
    $sc.WorkingDirectory = $repoRoot
    if (Test-Path $iconFile) {
        $sc.IconLocation = $iconFile
    } elseif ($useNativeExe) {
        $sc.IconLocation = $trayExe
    }
    $sc.Description = $desc
    $sc.Save()
}

Write-TrayShortcut $startMenuLnk "AnyMath OCR — локальное распознавание домашних работ (иконка в трее)"
Write-Output "Start Menu shortcut created: $startMenuLnk"

if ($WithStartup) {
    $startupLnk = Join-Path ([Environment]::GetFolderPath("Startup")) "AnyMath OCR.lnk"
    Write-TrayShortcut $startupLnk "AnyMath OCR — локальное распознавание домашних работ (автозапуск)"
    Write-Output "Startup shortcut created: $startupLnk"
}
