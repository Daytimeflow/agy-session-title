[CmdletBinding()]
param([switch]$Symlink, [switch]$Rebuild, [string]$Dir, [switch]$Help)

$ErrorActionPreference = 'Stop'
if ($Help) {
    Write-Output @'
Usage: install.ps1 [-Symlink] [-Rebuild] [-Dir <path>] [-Help]
  -Symlink  Link to this checkout, falling back to a Windows junction.
  -Rebuild  Rebuild from source using npm ci and npm run build.
  -Dir      Install to this path instead of ~/.gemini/config/plugins/agy-session-title.
'@
    exit 0
}

$root = Split-Path -Parent $PSScriptRoot
$manual = $PSBoundParameters.ContainsKey('Dir')
$stage = $null
$oldPath = $env:Path
try {
    if ($manual -and [string]::IsNullOrWhiteSpace($Dir)) { throw 'Expected a path after -Dir.' }
    $destination = if ($manual) { $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Dir) }
        else { Join-Path $env:USERPROFILE '.gemini/config/plugins/agy-session-title' }
    $destination = $destination.TrimEnd([char[]]@('\', '/'))
    if ($destination -eq ([IO.Path]::GetPathRoot($destination + '\')).TrimEnd('\')) { throw 'Choose a plugin directory below the drive root.' }

    $node = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $node) {
        $node = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    }
    if (-not $node) { throw 'Node.js was not found on PATH. Install Node.js 22+ from https://nodejs.org/ and reopen PowerShell.' }

    Push-Location -LiteralPath $root
    try {
        $nodePath = & $node.Source --input-type=module -e "import('./bin/node-runtime.mjs').then(m => console.log(m.findNode())).catch(e => { console.error(e.message); process.exitCode = 1 })"
        if ($LASTEXITCODE -ne 0 -or -not $nodePath) { throw 'Session Title could not start a supported Node.js runtime.' }
        $env:Path = (Split-Path -Parent $nodePath) + [IO.Path]::PathSeparator + $oldPath
        if ($Rebuild -or -not (Test-Path -LiteralPath 'dist' -PathType Container)) {
            if (-not (Test-Path -LiteralPath 'package-lock.json' -PathType Leaf) -or
                -not (Test-Path -LiteralPath 'scripts/build-server.mjs' -PathType Leaf)) {
                throw 'Build sources are unavailable. Use a complete release archive or a source checkout.'
            }
            $npm = Get-Command npm.cmd -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
            if (-not $npm) { $npm = Get-Command npm -CommandType Application -ErrorAction Stop | Select-Object -First 1 }
            & $npm.Source ci
            if ($LASTEXITCODE -ne 0) { throw 'npm ci failed.' }
            & $npm.Source run build
            if ($LASTEXITCODE -ne 0) { throw 'npm run build failed.' }
        }
        foreach ($bundle in @('app.html', 'cli.mjs', 'hook.mjs', 'server.mjs', 'worker.mjs')) {
            $item = Get-Item -LiteralPath "dist/$bundle" -ErrorAction SilentlyContinue
            if (-not $item -or $item.PSIsContainer -or $item.Length -eq 0) {
                throw "Missing or empty dist/$bundle. Use a complete release or run with -Rebuild."
            }
        }

        $agy = Get-Command agy -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        $native = $agy -and -not $manual -and -not $Symlink
        if (-not $native) {
            if (Get-Item -LiteralPath $destination -Force -ErrorAction SilentlyContinue) {
                throw "Plugin destination already exists. Uninstall it first or choose another -Dir. $destination"
            }
            $parent = Split-Path -Parent $destination
            [IO.Directory]::CreateDirectory($parent) | Out-Null
        }

        if ($Symlink) {
            try {
                New-Item -ItemType SymbolicLink -Path $destination -Target $root | Out-Null
            } catch {
                Write-Output 'Symbolic link creation failed. Trying a Windows junction.'
                New-Item -ItemType Junction -Path $destination -Target $root | Out-Null
            }
        } else {
            $stageParent = if ($native) { [IO.Path]::GetTempPath() } else { $parent }
            $stage = Join-Path $stageParent ('.agy-session-title-' + [Guid]::NewGuid().ToString('N'))
            [IO.Directory]::CreateDirectory($stage) | Out-Null
            $files = @('dist', 'plugin.json', 'hooks.json', 'mcp_config.json', 'bin', 'rules', 'skills',
                'LICENSE', 'README.md', 'README.zh-CN.md', 'CHANGELOG.md')
            foreach ($file in $files) { Copy-Item -LiteralPath $file -Destination $stage -Recurse }
            foreach ($folder in @('assets', 'scripts')) { [IO.Directory]::CreateDirectory((Join-Path $stage $folder)) | Out-Null }
            Copy-Item -LiteralPath 'assets/logo.svg', 'assets/hero-promo-zh.png', 'assets/hero-promo.png' -Destination (Join-Path $stage 'assets')
            Copy-Item -LiteralPath 'scripts/install.sh', 'scripts/uninstall.sh', 'scripts/install.ps1', 'scripts/uninstall.ps1' -Destination (Join-Path $stage 'scripts')
            $kind = if ($native) { 'agy' } else { 'manual' }
            [IO.File]::WriteAllText((Join-Path $stage '.agy-session-title-install-copy'), $kind + [Environment]::NewLine)

            if ($native) {
                Push-Location -LiteralPath $stage
                try {
                    & $agy.Source plugin validate . --strict
                    if ($LASTEXITCODE -ne 0) { throw 'agy plugin validate failed.' }
                    & $agy.Source plugin install .
                    if ($LASTEXITCODE -ne 0) { throw 'agy plugin install failed.' }
                } finally { Pop-Location }
            } else {
                [IO.Directory]::Move($stage, $destination)
                $stage = $null
            }
        }
    } finally { Pop-Location }

    if (-not $native) { Write-Output "Installed plugin files at $destination" }
    Write-Output 'Reload plugins or restart Antigravity, then open Session Title.'
    Write-Output ('Verify with: node "' + (Join-Path $destination 'bin/agy-title-cli.mjs') + '" --help')
} finally {
    $env:Path = $oldPath
    if ($stage -and [IO.Directory]::Exists($stage)) { [IO.Directory]::Delete($stage, $true) }
}
