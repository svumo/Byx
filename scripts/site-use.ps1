# Point a site's code folder (a junction) at a checkout. Used by workflow/site.js before screenshots and the local test suite,
# so a LocalWP WordPress site serves a branch's worktree. Example:
#   powershell -NoProfile -File scripts\site-use.ps1 -Link "C:\Users\me\Local Sites\mysite\app\public\wp-content\plugins\my-plugin" -Target C:\wt\abc-item1
# Safety: only a junction is ever removed (rmdir on a junction removes the link, never the files it points to). A real folder is left alone and the script fails.
param(
  [Parameter(Mandatory = $true)][string]$Link,
  [Parameter(Mandatory = $true)][string]$Target
)
$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $Target -PathType Container)) { Write-Error "target folder not found: $Target"; exit 2 }
$Target = (Resolve-Path -LiteralPath $Target).Path
if (Test-Path -LiteralPath $Link) {
  $item = Get-Item -LiteralPath $Link -Force
  if ($item.LinkType -ne 'Junction' -and $item.LinkType -ne 'SymbolicLink') { Write-Error "$Link is a real folder, not a link; refusing to replace it"; exit 3 }
  if ((@($item.Target) -join '') -eq $Target) { Write-Output "already -> $Target"; exit 0 }
  cmd /c rmdir "$Link" | Out-Null
  if (Test-Path -LiteralPath $Link) { Write-Error "could not remove the old link $Link"; exit 4 }
}
New-Item -ItemType Junction -Path $Link -Target $Target | Out-Null
Write-Output "$Link -> $Target"
