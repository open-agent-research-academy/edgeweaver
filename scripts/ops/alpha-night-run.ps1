# EdgeweaverAlphaNightLoop owns this scheduled invocation. The host must keep one active task.
param(
  [ValidatePattern('^[a-zA-Z0-9.-]+$')][string]$Model = 'claude-sonnet-5',
  [ValidateSet('low','medium','high','xhigh','max')][string]$Effort,
  [switch]$HoldDelivery
)
$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).Path
Set-Location -LiteralPath $repo
. (Join-Path $PSScriptRoot 'runtime-git.ps1')
if (-not $?) { throw 'Runtime Git isolation failed' }
$logDir = Join-Path $repo 'logs'
$log = Join-Path $logDir 'alpha-night.log'
$oldErrorAction = $ErrorActionPreference
$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
function UtcNow { [datetime]::UtcNow.ToString("yyyy-MM-ddTHH:mm:ss.fff'Z'", [Globalization.CultureInfo]::InvariantCulture) }
function Write-NightStatus($message) { Add-Content -LiteralPath $log -Value "$(UtcNow) ALPHA NIGHT $message" }

try {
  $orientation = & node scripts/waking/orient.mjs --diary-day --being alpha
  $runId = @($orientation | Where-Object { $_ -cmatch '^run-id: nl-\d{4}-\d{2}-\d{2}$' })
  if ($LASTEXITCODE -ne 0 -or $runId.Count -ne 1) { throw 'orientation unverified' }
  $env:EDGEWEAVER_NIGHT_LOOP_RUN_ID = $runId[0].Substring(8)
  $env:EDGEWEAVER_NIGHT_LOOP_ORIGIN = 'scheduled'
  $env:EDGEWEAVER_NIGHT_LOOP_INVOCATION = [guid]::NewGuid().ToString('D')
  $modelArgs = @('--model', $Model)
  if ($Effort) { $modelArgs += @('--effort', $Effort) }
  Remove-Item Env:CLAUDECODE, Env:CLAUDE_CODE_SESSION_ID, Env:CLAUDE_CODE_ENTRYPOINT -ErrorAction SilentlyContinue
  Write-NightStatus "$env:EDGEWEAVER_NIGHT_LOOP_RUN_ID started"
  $started = UtcNow
  # Windows PowerShell 5.1 wraps native stderr in ErrorRecords. Capture locally and
  # let the verifier inspect the final envelope; never copy its contents into ops logs.
  $ErrorActionPreference = 'Continue'
  $result = & claude -p '/night-loop-lite-alpha' @modelArgs --output-format json 2>&1
  $cliExit = $LASTEXITCODE
  $ended = UtcNow
  $ErrorActionPreference = 'Stop'
  if ($null -eq $cliExit) { throw 'missing model process exit' }
  $senderArgs = @('--complete-night', $cliExit, $started, $ended)
  if ($HoldDelivery) { $senderArgs += '--hold-delivery' }
  $OutputEncoding = New-Object System.Text.UTF8Encoding $false
  $status = ($result -join "`n") | & node scripts/ops/send-telegram-alpha.mjs @senderArgs
  $exitCode = $LASTEXITCODE
  Add-Content -LiteralPath $log -Value $status
  exit $exitCode
} catch {
  Write-NightStatus 'held: launcher could not verify scheduled generation'
  exit 1
} finally {
  $ErrorActionPreference = $oldErrorAction
}
