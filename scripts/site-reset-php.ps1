# Restart a LocalWP site's PHP workers so they stop remembering the folder a plugin junction used to point at (see workflow/site.js, settings.site.reset).
# Local starts php-cgi itself and starts it again when it exits, so this stops the workers whose command line contains -Match and waits until the same number
# are back and answering. Example:
#   powershell -NoProfile -File scripts\site-reset-php.ps1 -Match "iu-u53FKw\conf\php"
# Safety: only php-cgi.exe processes whose command line contains -Match are stopped; nothing else.
param(
  [Parameter(Mandatory = $true)][string]$Match,
  [int]$WaitSeconds = 60
)
$ErrorActionPreference = 'Stop'
function Get-Workers { @(Get-CimInstance Win32_Process -Filter "Name='php-cgi.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($Match) }) }
$old = Get-Workers
if ($old.Count -eq 0) { Write-Error "no php-cgi workers match '$Match' (is the site running in Local?)"; exit 2 }
$ports = @($old | ForEach-Object { if ($_.CommandLine -match '-b\s+([\d\.]+):(\d+)') { [int]$Matches[2] } })
$oldIds = @($old | ForEach-Object { $_.ProcessId })
$oldIds | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }
$deadline = (Get-Date).AddSeconds($WaitSeconds)
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Milliseconds 400
  $now = Get-Workers
  $fresh = @($now | Where-Object { $oldIds -notcontains $_.ProcessId })
  if ($fresh.Count -ge $old.Count) {
    $up = $true
    foreach ($p in $ports) { if (-not (Test-NetConnection -ComputerName 127.0.0.1 -Port $p -InformationLevel Quiet -WarningAction SilentlyContinue)) { $up = $false } }
    if ($up) { Write-Output ("restarted " + $fresh.Count + " php-cgi worker(s)"); exit 0 }
  }
}
Write-Error "the php-cgi workers did not come back within $WaitSeconds s"
exit 3
