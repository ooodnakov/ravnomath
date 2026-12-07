param(
    [string]$EnvFile = (Join-Path $PSScriptRoot "..\..\.env.ocr-worker"),
    [switch]$Once
)

$ErrorActionPreference = "Stop"

if (Test-Path $EnvFile) {
    Get-Content $EnvFile | ForEach-Object {
        $line = $_.Trim()
        if (-not $line -or $line.StartsWith("#")) { return }
        $idx = $line.IndexOf("=")
        if ($idx -lt 1) { return }
        $name = $line.Substring(0, $idx).Trim()
        $val = $line.Substring($idx + 1).Trim().Trim('"').Trim("'")
        [Environment]::SetEnvironmentVariable($name, $val, "Process")
    }
}

$repoRoot = Resolve-Path (Join-Path $PSScriptRoot "..\..")
$python = Join-Path $repoRoot ".venv\Scripts\python.exe"
if (-not (Test-Path $python)) {
    $python = "python"
}

$workerArgs = @("-u", (Join-Path $PSScriptRoot "worker.py"))
if ($Once) {
    $workerArgs += "--once"
}

& $python @workerArgs
