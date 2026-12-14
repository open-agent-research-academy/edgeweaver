# run-face.ps1 - TEST MODE: the face renderer (MuseTalk 1.5 in the ew-face container, on the local GPU).
# The container is third-party model code with network access, so it sees only what it needs:
# three subfolders of the runtime folder (MuseTalk code and weights, avatars, recordings) and this
# folder (the service code, read-only). Not the runtime folder's prompts\ (the assembled soul
# prompt) or its config, no keys, no soul repo, not this repo.
#   .\run-face.ps1                      start it in the background on ws://127.0.0.1:8791; returns when ready
#   .\run-face.ps1 -Stop                stop it
#   .\run-face.ps1 -Mode --prepare      one-time avatar preparation from <avatar>\source.mp4
#   .\run-face.ps1 -Mode --bench,180    sustained speed test        (-Mode --profile: where the time goes)
param(
  [string]$Runtime = $(if ($env:EW_FACE_RUNTIME) { $env:EW_FACE_RUNTIME } else { Join-Path (Split-Path (Resolve-Path "$PSScriptRoot\..\..\..")) "edgeweaver-face-runtime" }),
  [string]$Avatar = "standin-listen",
  [string[]]$Mode = @("--serve"),
  [switch]$Stop
)
$ErrorActionPreference = "Stop"
cmd /c "docker rm -f ew-face >nul 2>&1"     # through cmd: PowerShell 5.1 turns a native stderr line into an error
if ($Stop) { "face renderer stopped"; return }
if (-not (Test-Path "$Runtime\MuseTalk\models\musetalkV15\unet.pth")) { throw "No MuseTalk weights under $Runtime\MuseTalk\models (see README.md in this folder)" }
New-Item -ItemType Directory -Force "$Runtime\out" | Out-Null
$run = @("--name", "ew-face", "--gpus", "all", "-p", "127.0.0.1:8791:8791",
         "-e", "HF_HUB_OFFLINE=1", "-e", "TRANSFORMERS_OFFLINE=1",
         "-v", "${Runtime}\MuseTalk:/rt/MuseTalk", "-v", "${Runtime}\avatars:/rt/avatars", "-v", "${Runtime}\out:/rt/out",
         "-v", "${PSScriptRoot}:/svc:ro",
         "ew-face", "python", "/svc/face_service.py", "--avatar", "/rt/avatars/$Avatar") + $Mode
# the renderer's tuning switches reach the container only when set in this shell (e.g. $env:EW_FACE_MATTE = "off")
$tune = @(); foreach ($n in "EW_FACE_MATTE", "EW_FACE_TEX", "EW_FACE_ZONE", "EW_FACE_ROW0") { if (Test-Path "env:$n") { $tune += @("-e", $n) } }
$run = $tune + $run
if ($Mode -notcontains "--serve") { docker run --rm @run; return }

docker run -d @run | Out-Null
"starting the face renderer (about a minute: models load, then the GPU warms up)..."
for ($i = 0; $i -lt 90; $i++) {
  Start-Sleep -Seconds 2
  $log = cmd /c "docker logs ew-face 2>&1"
  if ($log -match "face service ready") { "face renderer ready on ws://127.0.0.1:8791   (stop it with: .\run-face.ps1 -Stop)"; return }
  $running = cmd /c "docker inspect -f {{.State.Running}} ew-face 2>&1"
  if ($running -ne "true" -or $log -match "Traceback") { $log | Select-Object -Last 15; throw "the face renderer failed to start (its last lines are above)" }
}
throw "the face renderer did not report ready within 3 minutes (see: docker logs ew-face)"
