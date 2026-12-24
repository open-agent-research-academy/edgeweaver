# talk.ps1 - TEST MODE, one command: start the face renderer, start the conversation server, open the page.
#   .\talk.ps1                 the mind is Genesis's soul files, read-only, no memory (decisions.md D51-film)
#   .\talk.ps1 -Testweaver     the mind is the throwaway test persona
#   .\talk.ps1 -Avatar <name>  use another prepared face from the runtime folder's avatars\
#   .\talk.ps1 -Stop           stop the renderer and the conversation server
param(
  [string]$Avatar = "",
  [string]$Soul = "..\edgeweaver-soul",
  [string]$Name = "Genesis",
  [switch]$Testweaver,
  [switch]$NoBrowser,
  [switch]$Stop
)
$ErrorActionPreference = "Stop"
$repo = (Resolve-Path "$PSScriptRoot\..\..\..").Path
$url = "http://127.0.0.1:8795"

# the conversation server we started earlier, if any (found by its command line, never by port alone)
$old = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object { $_.CommandLine -like "*face-live-server.mjs*" }
if ($Stop) {
  $old | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
  & "$PSScriptRoot\run-face.ps1" -Stop
  "conversation server stopped"
  return
}

if ($Avatar) { & "$PSScriptRoot\run-face.ps1" -Avatar $Avatar } else { & "$PSScriptRoot\run-face.ps1" }

$old | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }      # restart it so the persona asked for is the one loaded
$nodeArgs = @("scripts/test-mode/face-live-server.mjs")
if (-not $Testweaver) { $nodeArgs += @("--soul", $Soul, "--name", $Name) }
Start-Process node -ArgumentList $nodeArgs -WorkingDirectory $repo -WindowStyle Minimized
$up = $false
for ($i = 0; $i -lt 30 -and -not $up; $i++) {
  Start-Sleep -Seconds 1
  try { $h = Invoke-RestMethod "$url/health" -TimeoutSec 2; $up = $true } catch { }
}
if (-not $up) { throw "the conversation server did not answer on $url (run it by hand to see why: node scripts/test-mode/face-live-server.mjs)" }
"conversation server ready: $($h.persona), mind $($h.model)"
"open $url in Chrome, press Start, and talk. Headphones keep it from hearing itself."
if (-not $NoBrowser) { Start-Process $url }
