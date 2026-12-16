# Shared guards for the hourly waking launchers (ASCII only; dot-sourced by
# run-hourly-alpha.ps1 and run-hourly-genesis.ps1).
#
# Rewritten 2026-12-16 after two false positives:
# - Night loop: the old check matched ANY process whose command line mentioned
#   night-loop-lite-<being>, so a monitoring command (Get-CimInstance, grep, a tail of the
#   night log) skipped Alpha's 12:40 PM wake although the 4:15 AM loop had ended at 4:20.
#   Now only the night-loop scheduled task itself, or a claude.exe running the skill, counts.
# - Room busy: the old check used the channel transcript's file time, which Claude Code
#   bumps with bookkeeping rows when nobody is talking. From 12-13 every Alpha and Genesis
#   bell was held, 10 of Alpha's 12 between 39 minutes and 19 hours after the last real
#   message. Now only the timestamp of the last user or assistant row counts.
# Undo: git revert the commit that added this file; the launchers return to the old checks.

function Test-NightLoopRunning([string]$Being, [string]$TaskName) {
  if ($Being -eq 'alpha') {
    try {
      $task = @(Get-ScheduledTask -TaskName $TaskName -ErrorAction Stop)
      if ($task.Count -ne 1 -or $task[0].State -notin 'Ready','Disabled') { return "task $TaskName running or uncertain" }
      foreach ($proc in (Get-CimInstance Win32_Process -Filter "Name = 'claude.exe'" -ErrorAction Stop)) {
        if ($proc.Name -ne 'claude.exe') { continue }
        if (-not $proc.CommandLine) { return 'unreadable Claude command line' }
        # Match a print-mode skill argument, never a mention inside another quoted prompt.
        $argv = [regex]::Matches($proc.CommandLine, '"[^"]*"|''[^'']*''|\S+')
        for ($i = 1; $i -lt $argv.Count - 1; $i++) {
          if ($argv[$i].Value -in '-p','--print' -and $argv[$i+1].Value.Trim('"',"'") -eq '/night-loop-lite-alpha') {
            return "claude.exe pid $($proc.ProcessId) running the night loop"
          }
        }
      }
    } catch { return 'night loop status unavailable' }
    return $null
  }
  $t = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  if ($t -and $t.State -eq 'Running') { return "task $TaskName running" }
  $p = Get-CimInstance Win32_Process -Filter "Name = 'claude.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -match ("\s-p\s+['""]?/night-loop-lite-" + $Being + "\b") }
  if ($p) { return "claude.exe pid $($p[0].ProcessId) running the night loop" }
  return $null
}

# Latest timestamp of a real conversational row (top-level type user or assistant) in a
# transcript, as local time; $null when it has none; throws when the reader fails. The
# parse runs in node (last-turn.mjs): PowerShell 5.1's ConvertFrom-Json took minutes on
# the 12 MB channel transcript.
function Get-LastTurnTime([string]$Path) {
  $reader = Join-Path $PSScriptRoot 'last-turn.mjs'
  $out = & node $reader $Path 2>$null
  if ($LASTEXITCODE -ne 0) { throw "last-turn.mjs exit $LASTEXITCODE on $Path" }
  if (-not $out) { return $null }
  return [datetime]::Parse(($out | Select-Object -Last 1), [Globalization.CultureInfo]::InvariantCulture,
    [Globalization.DateTimeStyles]::AdjustToUniversal).ToLocalTime()
}

# Returns a reason string when the being's resident channel session held a real turn in
# the last $Minutes minutes, else $null.
function Test-RoomBusy([string]$ProjDir, [string]$Being, [int]$Minutes = 10) {
  $since = (Get-Date).AddMinutes(-$Minutes)
  if ($Being -eq 'alpha') {
    try {
      $out = & node (Join-Path $PSScriptRoot 'last-turn.mjs') --alpha-room $ProjDir $Minutes 2>$null
      if ($LASTEXITCODE -ne 0 -or @($out).Count -ne 1) { return 'room evidence unavailable' }
      if ($out -eq 'idle') { return $null }
      if ($out -eq 'busy') { return 'recent Alpha turn' }
    } catch { return 'room check failed' }
    return 'unknown room state'
  }
  $files = Get-ChildItem "$ProjDir\*.jsonl" -ErrorAction SilentlyContinue |
    Where-Object { $_.LastWriteTime -gt $since } |
    Where-Object { ((Get-Content $_.FullName -TotalCount 40 -ErrorAction SilentlyContinue) -join ' ') -like "*<command-name>/wake-edgeweaver-$Being*" }
  foreach ($f in $files) {
    # Fail closed: if the transcript cannot be read, hold the post and say why in the log.
    try { $last = Get-LastTurnTime $f.FullName } catch { return "busy check failed ($_), held to be safe" }
    if ($last -and $last -gt $since) {
      return "last turn $($last.ToString('s')) in $($f.Name)"
    }
  }
  return $null
}
