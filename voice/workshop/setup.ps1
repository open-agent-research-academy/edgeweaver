# setup.ps1   the voice workshop: two open voice makers, their files and the measuring tools, all inside this folder.
# Copy this folder to a computer with an NVIDIA card (12 GB or more) and about 25 GB of room, then run it there. Needs uv and ffmpeg.
# Deleting the folder takes all of it away.
$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'; Set-Location $PSScriptRoot
(Get-Process -Id $PID).PriorityClass = 'BelowNormal' # whatever else the computer is doing goes first
$env:HF_HOME = "$PSScriptRoot\models\hf"; $env:HF_HUB_DISABLE_PROGRESS_BARS = '1'; $env:HF_HUB_DISABLE_SYMLINKS_WARNING = '1'; $env:UV_LINK_MODE = 'copy'
# each maker has its own Python, because their parts do not mix; .venv also holds the measuring tools
$parts = [ordered]@{ '.venv' = 'qwen-tts', 'soundfile', 'librosa', 'praat-parselmouth', 'faster-whisper', 'speechbrain', 'pyloudnorm'; '.venv-vox' = 'voxcpm', 'soundfile' }
foreach ($v in $parts.Keys) {
  if (-not (Test-Path $v)) { uv venv --python 3.12 --quiet $v }
  uv pip install --quiet --python "$v\Scripts\python.exe" --torch-backend=auto torch torchaudio; if ($LASTEXITCODE) { "torch did not install in $v"; exit 1 }
  uv pip install --quiet --python "$v\Scripts\python.exe" --torch-backend=auto @($parts[$v]); if ($LASTEXITCODE) { "$v is not complete"; exit 1 }
}
# the makers' files from their own pages, about 14 GB; both makers are Apache-2.0
& .venv\Scripts\python.exe -c "
from huggingface_hub import snapshot_download, HfApi
for name in ('openbmb/VoxCPM2', 'Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign', 'Qwen/Qwen3-TTS-12Hz-1.7B-Base', 'Systran/faster-whisper-small.en', 'speechbrain/spkrec-ecapa-voxceleb'):
    i = HfApi().model_info(name); snapshot_download(name); print(name, '| licence', (i.card_data or {}).get('license'), '| version', i.sha[:8], flush=True)
"
if ($LASTEXITCODE) { 'a file did not come'; exit 1 }
'The workshop is ready.'
