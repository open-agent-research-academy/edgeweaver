# Offline Windows PowerShell regression. Run with powershell -NoProfile -File alpha-guards.test.ps1
$ErrorActionPreference = 'Stop'
$root = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
$dir = Join-Path $root 'scripts\waking'
function Check($ok, $label) { if (-not $ok) { throw "Failed $label" } }
function Get-ScheduledTask { [pscustomobject]@{State=$state} }
function Get-CimInstance { [pscustomobject]@{Name='claude.exe';CommandLine=$line;ProcessId=7} }
function claude { [IO.File]::WriteAllText("$root\called", "$env:EW_HOLD_POST") }
function Get-Date { Microsoft.PowerShell.Utility\Get-Date -Hour 12 }
$oldPath = Get-Location
$oldHold = $env:EW_HOLD_POST
try {
  New-Item -ItemType Directory $dir,"$root\logs","$root\scripts\ops","$root\avatars\alpha" | Out-Null
  foreach ($name in 'wake-guards.ps1','last-turn.mjs','post-hour.mjs','run-hourly-alpha.ps1') {
    Copy-Item "$PSScriptRoot\$name" $dir
  }
  'function Get-FleetModelArgs {}' | Set-Content "$root\scripts\ops\model-policy.ps1"
  . "$dir\wake-guards.ps1"
  $state = 'Running'
  $line = 'claude.exe -p "monitor -p /night-loop-lite-alpha now"'
  Check (Test-NightLoopRunning alpha task) 'running'
  $state = 'Ready'
  Check (-not (Test-NightLoopRunning alpha task)) 'monitor'
  $line = 'claude.exe -p "/night-loop-lite-alpha"'
  Check (Test-NightLoopRunning alpha task) 'night skill'
  $line = 'claude.exe -p "/night-loop-lite-alpha-old"'
  Check (-not (Test-NightLoopRunning alpha task)) 'similar name'
  Check (Test-RoomBusy "$root\missing" alpha) 'missing'
  Check (Test-RoomBusy $root alpha) 'empty'
  $file = "$root\a.jsonl"
  $header = '{"type":"system","text":"<command-name>/wake-edgeweaver-alpha</command-name>"}'
  $idle = '{"type":"user","timestamp":"2020-01-01T00:00:00Z"}'
  $live = @{type='assistant';timestamp=[datetime]::UtcNow.ToString('o')} | ConvertTo-Json -Compress
  $big = '{"type":"progress","data":"' + ('x' * 4300000) + '"}'
  foreach ($rows in @($idle,$header,"$header`n$live`n$big","$header`n$idle`n{","$header`n$idle`n{bad}`n$big","$header`n$idle`n{""type"":""user""}")) {
    [IO.File]::WriteAllText($file, $rows)
    Check (Test-RoomBusy $root alpha) 'unknown or live'
  }
  [IO.File]::WriteAllText($file, "$header`n$idle`n$big")
  [IO.File]::WriteAllText("$root\b.jsonl", $live)
  Check (-not (Test-RoomBusy $root alpha)) 'idle despite bookkeeping and unrelated conversation'
  $env:EW_HOLD_POST = '1'
  & "$dir\run-hourly-alpha.ps1"
  Check ((Get-Content "$root\called") -eq '1') 'inherited launcher hold'
  'globalThis.fetch = () => process.exit(90)' | Set-Content "$root\offline.mjs"
  # A held send must stop before attempting even the fixture env file.
  $ErrorActionPreference = 'Continue'
  $result = 'test' | node --import "$([uri]::new("$root\offline.mjs"))" "$dir\post-hour.mjs" --being alpha 2>&1
  Check ($LASTEXITCODE -eq 1 -and "$result" -match 'held by EW_HOLD_POST') 'sender hold'
  $env:EW_HOLD_POST = ''
  foreach ($topic in '','1','0','2junk','-1','2147483648') {
    @('ALPHA_BOT_TOKEN=fake','ALPHA_GROUP_ID=-1',"EW_HOURS_TOPIC_ALPHA=$topic") | Set-Content "$root\avatars\alpha\.env.local" -Encoding Ascii
    $result = 'test' | node --import "$([uri]::new("$root\offline.mjs"))" "$dir\post-hour.mjs" --being alpha 2>&1
    Check ($LASTEXITCODE -eq 1 -and "$result" -match 'non-General') "topic $topic"
  }
  'PASS Alpha wake guards'
} finally {
  Set-Location $oldPath
  $env:EW_HOLD_POST = $oldHold
  if ((Split-Path $root -Parent) -eq [IO.Path]::GetTempPath().TrimEnd('\') -and (Split-Path $root -Leaf) -match '^[a-f0-9-]{36}$') {
    Remove-Item -LiteralPath $root -Recurse -Force
  }
}
