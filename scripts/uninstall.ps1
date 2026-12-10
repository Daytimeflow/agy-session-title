[CmdletBinding()]
param([switch]$PurgeData, [string]$Dir, [switch]$Help)

$ErrorActionPreference = 'Stop'
if ($Help) {
    Write-Output @'
Usage: uninstall.ps1 [-PurgeData] [-Dir <path>] [-Help]
  -PurgeData  Delete standard App and CLI plugin data, including settings, rollback records and cached credentials.
  -Dir        Remove a custom installation instead of ~/.gemini/config/plugins/agy-session-title.
'@
    exit 0
}

if ($PSBoundParameters.ContainsKey('Dir') -and [string]::IsNullOrWhiteSpace($Dir)) { throw 'Expected a path after -Dir.' }
$standard = Join-Path $env:USERPROFILE '.gemini/config/plugins/agy-session-title'
$destination = if ($Dir) { $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Dir) } else { $standard }
$destination = $destination.TrimEnd([char[]]@('\', '/'))
if ($destination -eq ([IO.Path]::GetPathRoot($destination + '\')).TrimEnd('\')) { throw 'Choose a plugin directory below the drive root.' }
$item = Get-Item -LiteralPath $destination -Force -ErrorAction SilentlyContinue
if ($item) {
    $manifest = Join-Path $destination 'plugin.json'
    if (-not $item.PSIsContainer -or -not (Test-Path -LiteralPath $manifest -PathType Leaf) -or
        (Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json).name -cne 'agy-session-title') {
        throw "Cannot identify an agy-session-title installation at $destination"
    }
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        if ($item.LinkType -notin @('Junction', 'SymbolicLink') -or
            -not (Test-Path -LiteralPath (Join-Path $destination 'bin/session-title-mcp.mjs') -PathType Leaf)) {
            throw "Cannot identify a link to Session Title at $destination"
        }
        # Delete the link itself. Recursive removal could traverse its target.
        [IO.Directory]::Delete($destination)
    } else {
        foreach ($protected in @('.git', 'src')) {
            if (Get-Item -LiteralPath (Join-Path $destination $protected) -Force -ErrorAction SilentlyContinue) {
                throw "Refusing to remove a directory containing .git or src. $destination"
            }
        }
        $marker = Get-Item -LiteralPath (Join-Path $destination '.agy-session-title-install-copy') -Force -ErrorAction SilentlyContinue
        if (-not $marker -or $marker.PSIsContainer -or ($marker.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "Refusing to remove a directory without the installer marker. $destination"
        }
        $agy = Get-Command agy -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($agy -and $destination -eq [IO.Path]::GetFullPath($standard) -and
            (Get-Content -LiteralPath $marker.FullName -Raw).Trim() -eq 'agy') {
            & $agy.Source plugin uninstall agy-session-title
            if ($LASTEXITCODE -ne 0) { throw 'agy plugin uninstall failed.' }
        } else {
            [IO.Directory]::Delete($destination, $true)
        }
    }
    Write-Output "Uninstalled plugin from $destination"
} else {
    Write-Output "No plugin installation found at $destination"
}

if ($PurgeData) {
    foreach ($surface in @('antigravity', 'antigravity-cli')) {
        $data = Join-Path $env:USERPROFILE ".gemini/$surface/plugin_data/agy-session-title"
        $item = Get-Item -LiteralPath $data -Force -ErrorAction SilentlyContinue
        if ($item -and $item.PSIsContainer) {
            $recursive = -not ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)
            [IO.Directory]::Delete($item.FullName, $recursive)
        } elseif ($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            [IO.File]::Delete($item.FullName)
        }
    }
    Write-Output 'Removed standard App and CLI plugin data.'
} else {
    Write-Output 'Plugin settings, rollback data, and cached credentials were preserved.'
}
Write-Output 'Reload plugins or restart Antigravity.'
