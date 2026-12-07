param(
    [string]$EnvFile = (Join-Path $PSScriptRoot "..\..\.env.ocr-worker"),
    [switch]$Paused
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

# Enforce single tray instance
$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, "Local\AnyMathOcrTrayMutex", [ref]$createdNew)
if (-not $createdNew) {
    exit 0
}

[System.Windows.Forms.Application]::EnableVisualStyles()

$scriptDir = $PSScriptRoot
$repoRoot = (Resolve-Path (Join-Path $scriptDir "..\..")).Path
$workerScript = Join-Path $scriptDir "worker.py"
$logFile = Join-Path $scriptDir "worker.log"
$statusFile = Join-Path $scriptDir "status.json"
$launchVbs = Join-Path $scriptDir "launch-tray.vbs"
$iconFile = Join-Path $scriptDir "anymath-ocr.ico"
$startupLnk = Join-Path ([Environment]::GetFolderPath("Startup")) "AnyMath OCR.lnk"

$pythonExe = Join-Path $repoRoot ".venv\Scripts\pythonw.exe"
if (-not (Test-Path $pythonExe)) {
    $pythonExe = Join-Path $repoRoot ".venv\Scripts\python.exe"
}
if (-not (Test-Path $pythonExe)) {
    $pythonExe = "pythonw.exe"
}

function Load-WorkerEnv([string]$path) {
    $map = @{}
    if (Test-Path $path) {
        Get-Content $path -Encoding UTF8 | ForEach-Object {
            $line = $_.Trim()
            if (-not $line -or $line.StartsWith("#")) { return }
            $idx = $line.IndexOf("=")
            if ($idx -lt 1) { return }
            $name = $line.Substring(0, $idx).Trim()
            $val = $line.Substring($idx + 1).Trim().Trim('"').Trim("'")
            $map[$name] = $val
        }
    }
    return $map
}

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class TrayNative {
    [DllImport("user32.dll", CharSet = CharSet.Auto)]
    public static extern bool DestroyIcon(IntPtr handle);
}
"@

function New-StateIcon([System.Drawing.Color]$bgColor, [System.Drawing.Color]$dotColor, [bool]$showDot) {
    $size = 32
    $bmp = New-Object System.Drawing.Bitmap($size, $size)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.Clear([System.Drawing.Color]::Transparent)

    $bgBrush = New-Object System.Drawing.SolidBrush($bgColor)
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $r = 7
    $d = $r * 2
    $path.AddArc(2, 2, $d, $d, 180, 90)
    $path.AddArc($size - 2 - $d, 2, $d, $d, 270, 90)
    $path.AddArc($size - 2 - $d, $size - 2 - $d, $d, $d, 0, 90)
    $path.AddArc(2, $size - 2 - $d, $d, $d, 90, 90)
    $path.CloseFigure()
    $g.FillPath($bgBrush, $path)

    # Crisp sigma glyph in paper white
    $pen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(248, 250, 252), 2.4)
    $pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
    $pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
    $pen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
    $pts = @(
        (New-Object System.Drawing.PointF(21.5, 9.5)),
        (New-Object System.Drawing.PointF(10.5, 9.5)),
        (New-Object System.Drawing.PointF(17.5, 16.0)),
        (New-Object System.Drawing.PointF(10.5, 22.5)),
        (New-Object System.Drawing.PointF(21.5, 22.5))
    )
    $g.DrawLines($pen, $pts)

    if ($showDot) {
        $ringBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)
        $dotBrush = New-Object System.Drawing.SolidBrush($dotColor)
        $g.FillEllipse($ringBrush, 20, 20, 11, 11)
        $g.FillEllipse($dotBrush, 21.5, 21.5, 8, 8)
        $ringBrush.Dispose()
        $dotBrush.Dispose()
    }

    $pen.Dispose()
    $path.Dispose()
    $bgBrush.Dispose()
    $g.Dispose()

    $hIcon = $bmp.GetHicon()
    $icon = [System.Drawing.Icon]::FromHandle($hIcon).Clone()
    [TrayNative]::DestroyIcon($hIcon) | Out-Null
    $bmp.Dispose()
    return $icon
}

$icons = @{
    stopped  = New-StateIcon ([System.Drawing.Color]::FromArgb(100, 116, 139)) ([System.Drawing.Color]::Transparent) $false
    idle     = New-StateIcon ([System.Drawing.Color]::FromArgb(31, 79, 216))   ([System.Drawing.Color]::FromArgb(34, 197, 94)) $true
    working  = New-StateIcon ([System.Drawing.Color]::FromArgb(22, 128, 61))   ([System.Drawing.Color]::FromArgb(250, 204, 21)) $true
    gpu_busy = New-StateIcon ([System.Drawing.Color]::FromArgb(31, 79, 216))   ([System.Drawing.Color]::FromArgb(245, 158, 11)) $true
    error    = New-StateIcon ([System.Drawing.Color]::FromArgb(179, 38, 30))   ([System.Drawing.Color]::FromArgb(254, 202, 202)) $true
}

$script:workerProc = $null
$script:lastJobsDone = 0
$script:currentState = "stopped"
$script:targetUrl = "https://app.example.com"

function Stop-OcrWorker {
    if ($null -ne $script:workerProc) {
        $procId = $script:workerProc.Id
        try {
            if (-not $script:workerProc.HasExited) {
                # Kill worker and any child llama-server.exe cleanly so VRAM is immediately released
                Start-Process -FilePath "taskkill.exe" -ArgumentList "/PID $procId /T /F" -WindowStyle Hidden -Wait | Out-Null
            }
        } catch {
            # Ignore if already exited
        }
        try { $script:workerProc.Dispose() } catch {}
        $script:workerProc = $null
    }
    try {
        if (Test-Path $statusFile) { Remove-Item $statusFile -Force -ErrorAction SilentlyContinue }
    } catch {}
}

function Start-OcrWorker {
    if ($null -ne $script:workerProc -and -not $script:workerProc.HasExited) {
        return
    }
    $envMap = Load-WorkerEnv $EnvFile
    if (-not $envMap.ContainsKey("OCR_WORKER_SECRET") -or $envMap["OCR_WORKER_SECRET"].Length -lt 32) {
        $notifyIcon.ShowBalloonTip(
            4000,
            "AnyMath OCR",
            "Не найден корректный OCR_WORKER_SECRET в .env.ocr-worker",
            [System.Windows.Forms.ToolTipIcon]::Error
        )
        return
    }
    if ($envMap.ContainsKey("ANYMATH_URL") -and $envMap["ANYMATH_URL"]) {
        $script:targetUrl = $envMap["ANYMATH_URL"].TrimEnd("/")
    }

    try {
        if (Test-Path $statusFile) { Remove-Item $statusFile -Force -ErrorAction SilentlyContinue }
    } catch {}

    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $pythonExe
    $psi.Arguments = "-u `"$workerScript`" --status-file `"$statusFile`" --log-file `"$logFile`""
    $psi.WorkingDirectory = $repoRoot
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true

    foreach ($kv in $envMap.GetEnumerator()) {
        $psi.EnvironmentVariables[$kv.Key] = $kv.Value
    }
    $psi.EnvironmentVariables["PYTHONIOENCODING"] = "utf-8"

    $proc = New-Object System.Diagnostics.Process
    $proc.StartInfo = $psi

    if ($proc.Start()) {
        $script:workerProc = $proc
        $script:lastJobsDone = 0
    }
}

function Set-StartupShortcut([bool]$enable) {
    if ($enable) {
        $ws = New-Object -ComObject WScript.Shell
        $sc = $ws.CreateShortcut($startupLnk)
        $sc.TargetPath = "wscript.exe"
        $sc.Arguments = "`"$launchVbs`""
        $sc.WorkingDirectory = $repoRoot
        if (Test-Path $iconFile) { $sc.IconLocation = $iconFile }
        $sc.Description = "AnyMath OCR — локальное распознавание домашних работ"
        $sc.Save()
    } else {
        if (Test-Path $startupLnk) { Remove-Item $startupLnk -Force -ErrorAction SilentlyContinue }
    }
}

# Build Tray UI
$notifyIcon = New-Object System.Windows.Forms.NotifyIcon
$notifyIcon.Icon = $icons["stopped"]
$notifyIcon.Text = "AnyMath OCR — Выключен"
$notifyIcon.Visible = $true

$menu = New-Object System.Windows.Forms.ContextMenuStrip

$statusItem = New-Object System.Windows.Forms.ToolStripMenuItem("AnyMath OCR — Выключен")
$statusItem.Enabled = $false

$toggleItem = New-Object System.Windows.Forms.ToolStripMenuItem("Включить OCR")
$toggleItem.Font = New-Object System.Drawing.Font($toggleItem.Font, [System.Drawing.FontStyle]::Bold)

$openTeacherItem = New-Object System.Windows.Forms.ToolStripMenuItem("Открыть кабинет учителя")
$openLogItem = New-Object System.Windows.Forms.ToolStripMenuItem("Открыть лог воркера")
$startupItem = New-Object System.Windows.Forms.ToolStripMenuItem("Запускать при входе в Windows")
$startupItem.CheckOnClick = $true
$startupItem.Checked = (Test-Path $startupLnk)

$exitItem = New-Object System.Windows.Forms.ToolStripMenuItem("Выход")

$menu.Items.Add($statusItem) | Out-Null
$menu.Items.Add($toggleItem) | Out-Null
$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator)) | Out-Null
$menu.Items.Add($openTeacherItem) | Out-Null
$menu.Items.Add($openLogItem) | Out-Null
$menu.Items.Add($startupItem) | Out-Null
$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator)) | Out-Null
$menu.Items.Add($exitItem) | Out-Null

$notifyIcon.ContextMenuStrip = $menu

function Update-TrayUi {
    $running = ($null -ne $script:workerProc -and -not $script:workerProc.HasExited)
    $state = "stopped"
    $detail = "Выключен"
    $jobsDone = $script:lastJobsDone

    if ($running) {
        $state = "idle"
        $detail = "Запускается…"
        if (Test-Path $statusFile) {
            try {
                $raw = [System.IO.File]::ReadAllText($statusFile, [System.Text.Encoding]::UTF8)
                if ($raw) {
                    $st = $raw | ConvertFrom-Json
                    if ($st.state -and $icons.ContainsKey($st.state)) {
                        $state = $st.state
                    }
                    if ($st.detail) {
                        $detail = [string]$st.detail
                    }
                    if ($null -ne $st.jobsDone) {
                        $jobsDone = [int]$st.jobsDone
                    }
                }
            } catch {}
        }
    } elseif ($null -ne $script:workerProc -and $script:workerProc.HasExited) {
        $exitCode = $script:workerProc.ExitCode
        try { $script:workerProc.Dispose() } catch {}
        $script:workerProc = $null
        if ($exitCode -ne 0) {
            $state = "error"
            $detail = "Воркер завершился (код $exitCode)"
        }
    }

    if ($jobsDone -gt $script:lastJobsDone) {
        $script:lastJobsDone = $jobsDone
        $notifyIcon.ShowBalloonTip(
            3000,
            "AnyMath OCR",
            "Распознавание работы завершено (всего за сеанс: $jobsDone).",
            [System.Windows.Forms.ToolTipIcon]::Info
        )
    }

    if ($state -ne $script:currentState) {
        $script:currentState = $state
        $notifyIcon.Icon = $icons[$state]
    }

    $statusItem.Text = "AnyMath OCR — $detail"
    $toggleItem.Text = if ($running) { "Выключить OCR" } else { "Включить OCR" }

    # NotifyIcon.Text limit is 63 chars on Windows
    $tip = "AnyMath OCR: $detail"
    if ($tip.Length -gt 63) { $tip = $tip.Substring(0, 62) + "…" }
    $notifyIcon.Text = $tip
}

$toggleAction = {
    $running = ($null -ne $script:workerProc -and -not $script:workerProc.HasExited)
    if ($running) {
        Stop-OcrWorker
        Update-TrayUi
    } else {
        Start-OcrWorker
        Update-TrayUi
    }
}

$toggleItem.Add_Click($toggleAction)
$notifyIcon.Add_MouseClick({
    param($sender, $e)
    if ($e.Button -eq [System.Windows.Forms.MouseButtons]::Left) {
        & $toggleAction
    }
})

$openTeacherItem.Add_Click({
    Start-Process "$($script:targetUrl)/teacher"
})

$openLogItem.Add_Click({
    if (-not (Test-Path $logFile)) {
        "" | Out-File -FilePath $logFile -Encoding utf8
    }
    Start-Process "notepad.exe" -ArgumentList "`"$logFile`""
})

$startupItem.Add_Click({
    Set-StartupShortcut $startupItem.Checked
})

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 1500
$timer.Add_Tick({ Update-TrayUi })
$timer.Start()

$exitItem.Add_Click({
    $timer.Stop()
    Stop-OcrWorker
    $notifyIcon.Visible = $false
    $notifyIcon.Dispose()
    [System.Windows.Forms.Application]::Exit()
})

if (-not $Paused) {
    Start-OcrWorker
}
Update-TrayUi

$notifyIcon.ShowBalloonTip(
    2500,
    "AnyMath OCR",
    $(if ($Paused) { "Иконка в трее. Нажмите левой кнопкой, чтобы включить OCR." } else { "Локальный OCR-воркер запущен. Левый клик по иконке — пауза/пуск." }),
    [System.Windows.Forms.ToolTipIcon]::Info
)

try {
    [System.Windows.Forms.Application]::Run()
} finally {
    $timer.Stop()
    Stop-OcrWorker
    $notifyIcon.Visible = $false
    $notifyIcon.Dispose()
    foreach ($ic in $icons.Values) { try { $ic.Dispose() } catch {} }
    try { $mutex.ReleaseMutex() } catch {}
    $mutex.Dispose()
}
