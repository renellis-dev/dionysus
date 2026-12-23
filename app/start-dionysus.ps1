[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [ValidateSet('replay', 'follow', 'watchF1b')]
    [string]$Mode = 'watchF1b'
)

$ErrorActionPreference = 'Stop'
$node = (Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
if (-not $node) { throw 'Install Windows Node.js 24 with npm, then try again.' }
$version = [version](& $node -p 'process.versions.node')
if ($LASTEXITCODE -ne 0 -or $version -lt [version]'22.13.0') {
    throw 'Windows Node.js 22.13+ is required. Node.js 24 is recommended.'
}

Push-Location -LiteralPath $PSScriptRoot
try {
    if (-not (Test-Path -LiteralPath '..\voyage.js') -or -not (Test-Path -LiteralPath '..\rig\out-I\assets')) {
        throw 'Keep app inside the full dionysus checkout.'
    }
    $env:ELECTRON_RUN_AS_NODE = $null
    $env:DIONYSUS_WIN_DEPS = $null
    $env:DIONYSUS_WIN_DEPS_DIR = $null
    $env:L0_FOLLOW = $null
    $electron = Join-Path $PSScriptRoot 'node_modules\electron\dist\electron.exe'
    if (-not (Test-Path -LiteralPath $electron)) {
        # Never replace an existing WSL node_modules. Bootstrap pinned
        # packages in a separate Windows cache only on the first run.
        # Use LOCALAPPDATA when launched from a UNC path (\\wsl.localhost\...)
        # because npm.cmd / arborist cannot run on UNC roots.
        $cache = if ($PSScriptRoot.StartsWith('\\')) {
            Join-Path $env:LOCALAPPDATA 'Dionysus\win-deps'
        } else {
            Join-Path $PSScriptRoot '.cache\windows'
        }
        $electron = Join-Path $cache 'node_modules\electron\dist\electron.exe'
        $env:DIONYSUS_WIN_DEPS = '1'
        $env:DIONYSUS_WIN_DEPS_DIR = $cache
        $lock = (Get-FileHash -LiteralPath 'package-lock.json' -Algorithm SHA256).Hash
        $stamp = Join-Path $cache 'installed.lock'
        if (-not (Test-Path -LiteralPath $electron) -or -not (Test-Path -LiteralPath $stamp) -or
            (Get-Content -LiteralPath $stamp -Raw).Trim() -ne $lock) {
            Write-Host "Preparing Windows dependencies under $cache (first run needs internet)..."
            $npm = (Get-Command npm.cmd -CommandType Application).Source
            New-Item -ItemType Directory -Path $cache -Force | Out-Null
            Copy-Item -LiteralPath 'package.json', 'package-lock.json' -Destination $cache -Force
            $env:npm_config_cache = Join-Path $cache 'npm'
            $env:electron_config_cache = Join-Path $cache 'electron'
            Push-Location -LiteralPath $cache
            try {
                & $npm ci --include=dev --include=optional --ignore-scripts --no-audit --no-fund
                if ($LASTEXITCODE -ne 0) { throw 'Windows dependency installation failed. Check npm and network access.' }
                & $node (Join-Path $cache 'node_modules\electron\install.js')
                if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $electron)) {
                    throw 'Electron download failed. Check network access and retry.'
                }
            } finally {
                Pop-Location
            }
            Set-Content -LiteralPath $stamp -Value $lock -Encoding Ascii
        }
    }
    & $node (Join-Path $PSScriptRoot 'build.js')
    if ($LASTEXITCODE -ne 0) { throw 'Desktop build failed. See the Node.js error above.' }
    $env:DIONYSUS_START = $Mode.ToLowerInvariant()
    & $electron $PSScriptRoot
    if ($LASTEXITCODE -ne 0) { throw "Electron exited with code $LASTEXITCODE." }
} finally {
    Pop-Location
}
