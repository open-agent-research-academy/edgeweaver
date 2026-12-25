# run.ps1 <cpu|card> <vox|qwen> <arguments for voices.py...>   runs voices.py with the right Python, at low priority.
#   .\run.ps1 card vox design myjob --engine vox --raw 12
# measure, choose and clips run with qwen's Python, which holds the measuring tools. cpu cannot see the card at all: slow, but it
# leaves a card that is busy with something else alone.
$ErrorActionPreference = 'Continue'; Set-Location $PSScriptRoot; (Get-Process -Id $PID).PriorityClass = 'BelowNormal'
$env:HF_HOME = "$PSScriptRoot\models\hf"; $env:HF_HUB_OFFLINE = '1'; $env:HF_HUB_DISABLE_PROGRESS_BARS = '1'; $env:HF_HUB_DISABLE_SYMLINKS_WARNING = '1'
$env:PYTHONIOENCODING = 'utf-8'; $env:PYTHONWARNINGS = 'ignore'; $env:TOKENIZERS_PARALLELISM = 'false'
if ($args[0] -eq 'cpu') { $env:CUDA_VISIBLE_DEVICES = '-1'; $env:VOICE_DEVICE = 'cpu'; $env:OMP_NUM_THREADS = '10' } elseif ($args[0] -ne 'card') { 'say cpu or card first'; exit 1 }
$py = if ($args[1] -eq 'vox') { '.venv-vox\Scripts\python.exe' } else { '.venv\Scripts\python.exe' }
$rest = $args[2..($args.Count - 1)]; & $py voices.py @rest
