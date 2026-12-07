$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot

$compiler = Get-Command ISCC.exe -ErrorAction SilentlyContinue
if ($compiler) {
    $compilerPath = $compiler.Source
} else {
    $candidates = @(
        (Join-Path $env:LOCALAPPDATA "Programs\Inno Setup 6\ISCC.exe"),
        (Join-Path ${env:ProgramFiles(x86)} "Inno Setup 6\ISCC.exe"),
        (Join-Path $env:ProgramFiles "Inno Setup 6\ISCC.exe")
    )
    $compilerPath = $candidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
}
if (-not $compilerPath) {
    throw "Inno Setup 6 is required to build the Windows installer."
}

$package = Get-Content -LiteralPath (Join-Path $root "package.json") -Raw | ConvertFrom-Json
$constants = Get-Content -LiteralPath (Join-Path $root "src\core\constants.ts") -Raw
$versionMatch = [regex]::Match($constants, '(?m)^export const VERSION = "([^"]+)";')
if (-not $versionMatch.Success -or $package.version -ne $versionMatch.Groups[1].Value) {
    throw "The versions in package.json and src/core/constants.ts must match."
}

Push-Location $root
try {
    & bun run desktop:build
    if ($LASTEXITCODE -ne 0) { throw "Electrobun build failed with exit code $LASTEXITCODE." }

    & $compilerPath "/DAppVersion=$($package.version)" (Join-Path $root "scripts\windows-installer.iss")
    if ($LASTEXITCODE -ne 0) { throw "Installer compilation failed with exit code $LASTEXITCODE." }
} finally {
    Pop-Location
}
