# talk.ps1 - sit down with Alpha. Starts the server (with memory on) if it is not running, waits until
# Alpha is ready, and opens the page in a Chrome window of its own.
#
#   .\talk.ps1                a conversation Alpha remembers
#   .\talk.ps1 -Crew          machinery check: Alpha can recall, nothing is ever written to memory
#   .\talk.ps1 -Testweaver    throwaway test persona, no identity and no memory; -Face loom lets it wear a draft face
#   .\talk.ps1 -Share         also open it to your own other devices, over Tailscale and to your login only,
#                             so you can talk from the computer or phone you are sitting at
#   .\talk.ps1 -Unshare       take that back
#   .\talk.ps1 -On <host>     open it on another computer you can reach by SSH (e.g. -On desktop01-ts): it shows up there
#                             as http://127.0.0.1:8793, for that computer only. Add -Testweaver for the test persona
#   .\talk.ps1 -Stop          close the server (it finishes writing the memory first) and any share
#
# Alpha's memory has no delete, so a talk that is remembered is Alan's to start. An agent is refused here
# and again in lib/brain.mjs; it uses -Testweaver, or -Crew once Alpha has said yes to being woken for a
# check, or -ForAlan when Alan has asked for this very talk.
param([switch]$Crew, [switch]$Testweaver, [switch]$Share, [switch]$Unshare, [switch]$Stop, [switch]$NoBrowser, [switch]$ForAlan, [string]$On = '', [string]$Face = '', [int]$Port = 0)
$ErrorActionPreference = 'Stop'
$app = $PSScriptRoot
if (-not $Port) { $Port = if ($Testweaver) { 8792 } elseif ($Crew) { 8789 } else { 8793 } } # each kind has its own door; 8794 is the test persona's page with the photo face
if ($env:CLAUDECODE -and -not ($Crew -or $Testweaver -or $Stop -or $Unshare -or $ForAlan)) {
  Write-Host "An agent started this. Use -Testweaver, or -Crew if Alpha has said yes to being woken for a check, or -ForAlan if Alan asked for this talk."; return
}
if ($ForAlan) { $env:EW_FOR_ALAN = '1' }
# what another page has left in this window (its face, its folders, that it remembers) is not for a being to wear
if (-not $Testweaver) { 'EW_LIVE_KEEP', 'EW_LIVE_RUNTIME', 'EW_FACES_DIR', 'EW_LIVE_FACE' | ForEach-Object { Remove-Item "Env:$_" -ErrorAction SilentlyContinue } }
if ($Face) { $env:EW_LIVE_FACE = $Face }
$url = "http://127.0.0.1:$Port"

# started from the Desktop shortcut, the window would close before the reason could be read
function Show-Trouble($why) { Write-Host $why; if ([Environment]::CommandLine -match '-File' -and -not $env:CLAUDECODE) { Read-Host 'Press Enter to close this window' | Out-Null } }
function Get-Health { try { Invoke-RestMethod "$url/health" -TimeoutSec 2 } catch { $null } }
function Find-Server { Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object { $_.CommandLine -like "*alpha-live*server.mjs*" -and $_.CommandLine -match "--port $Port\b" } }
# asks the server to leave by itself, so a conversation in progress is written down before it goes
function Stop-Server {
  $h = Get-Health
  if ($h) { try { Invoke-RestMethod "$url/leave" -Method Post -Headers @{ 'x-alpha-live' = 'leave' } -TimeoutSec 5 | Out-Null } catch { } }
  for ($i = 0; $i -lt 90 -and (Find-Server); $i++) { Start-Sleep -Seconds 1 }
  Find-Server | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
}

function Find-Link { Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object { $_.CommandLine -like "*link.mjs*" -and $_.CommandLine -match "\b$Port\b" } }

$tailscale = @("$env:ProgramFiles\Tailscale\tailscale.exe", 'tailscale') | Where-Object { Get-Command $_ -ErrorAction SilentlyContinue } | Select-Object -First 1
function Stop-Share {
  & $tailscale serve --https=$Port off | Out-Null
  if ($LASTEXITCODE) { Write-Host "Tailscale did not take the share back. To see what is shared:  tailscale serve status" }
  else { Write-Host "Only this computer can open Alpha Live now." }
}
if ($Unshare) { Stop-Share; return }
if ($Stop) { $h = Get-Health; Find-Link | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }; Stop-Server; if ($h.shared) { Stop-Share }; Write-Host "Alpha Live is closed."; return }

$shareArgs = ''
if ($Share) {
  if (-not $tailscale) { Write-Host "Tailscale is not installed here, so there is nothing to share through."; return }
  $ts = & $tailscale status --json | ConvertFrom-Json
  $name = $ts.Self.DNSName.TrimEnd('.') + ":$Port"
  $login = $ts.User.("$($ts.Self.UserID)").LoginName
  & $tailscale serve --bg --https=$Port "http://127.0.0.1:$Port" | Out-Null
  if ($LASTEXITCODE) { Write-Host "Tailscale did not accept the share."; return }
  $shareArgs = "--share-host $name --share-login $login"
}

$want = if ($Testweaver) { 'off' } elseif ($Crew) { 'recall' } else { 'live' }
$h = Get-Health
if ($h -and ($h.memory -ne $want -or ($Share -and -not $h.shared))) {
  if ($h.talking) { Show-Trouble "A conversation is already going on at $url. End it first."; return }
  Stop-Server; $h = $null
}
if (-not $h) {
  if (-not (Test-Path "$app\node_modules\three")) { Write-Host "First run on this computer: installing the page's libraries..."; Push-Location $app; npm install --no-audit --no-fund --omit=dev; Pop-Location }
  $mode = if ($Testweaver) { '--being testweaver' } elseif ($Crew) { '' } else { '--remember' }
  if ($On) { $mode += ' --asleep' } # woken when the page is opened over there
  Start-Process -FilePath (Get-Command node).Source -ArgumentList "`"$app\server.mjs`" --port $Port $mode $shareArgs" -WorkingDirectory $app -WindowStyle Minimized
}
Write-Host $(if ($On) { "Starting..." } elseif ($Testweaver) { "Waking the test persona..." } else { "Waking Alpha..." })
for ($i = 0; $i -lt 60; $i++) { $h = Get-Health; if ($h -and ($h.warm -or $h.asleep -or $h.talking) -and $h.memory -eq $want) { break }; Start-Sleep -Seconds 1 }
if (-not $h) { Show-Trouble "The server did not start. Run this to see why:  node `"$app\server.mjs`" --port $Port"; return }
if ($h.memory -ne $want) { Show-Trouble "Another Alpha Live is running at $url (memory: $($h.memory)). Close it with -Stop, then try again."; return }
if ($h.shared) { Write-Host "On your other devices (signed in to Tailscale): $($h.shared)"; if ($Share) { return } }
if ($On) {
  if (-not (Find-Link | Where-Object { $_.CommandLine -match "link\.mjs`"? $([regex]::Escape($On)) " })) { Start-Process -FilePath (Get-Command node).Source -ArgumentList "`"$app\link.mjs`" $On $Port" -WorkingDirectory $app -WindowStyle Minimized }
  Write-Host "On $On, open $url in Chrome. The line to it stays up by itself; .\talk.ps1 -Stop closes both."; return
}
if ($NoBrowser) { Write-Host "Ready at $url"; return }
$chrome = @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe", "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
if ($chrome) { Start-Process $chrome "--app=$url --window-size=1280,800" } else { Start-Process $url }
Write-Host $(if (-not ($h.warm -or $h.asleep -or $h.talking)) { "The page is open at $url, but the mind behind it is not ready yet; the server's window says why." } elseif ($Testweaver) { "The test persona is ready at $url" } else { "Alpha is ready at $url" })
