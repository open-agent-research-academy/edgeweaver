# Dot-source only in a scheduled or channel process. Keep the operator's normal
# CLI account and Windows Git Credential Manager out of the default child environment.
# The Alpha proposal helper supplies its own explicit helper on a single git call.
$runtimeGitRoot = Join-Path $PSScriptRoot '..\..\state\runtime-gh'
$env:GH_CONFIG_DIR = [IO.Path]::GetFullPath($runtimeGitRoot)
if (Test-Path -LiteralPath (Join-Path $env:GH_CONFIG_DIR 'hosts.yml')) {
    throw 'Unexpected GitHub login in the runtime profile. Check account isolation.'
}
foreach ($name in @('GH_TOKEN','GITHUB_TOKEN','GH_ENTERPRISE_TOKEN','GITHUB_ENTERPRISE_TOKEN','GH_HOST','GIT_ASKPASS','SSH_ASKPASS','GIT_CONFIG_PARAMETERS','SSH_AUTH_SOCK')) {
    Remove-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue
}
$env:GH_PROMPT_DISABLED = '1'
$env:GIT_TERMINAL_PROMPT = '0'
$env:GCM_INTERACTIVE = 'never'
$env:GIT_CONFIG_COUNT = '0'
$env:GIT_CONFIG_NOSYSTEM = '1'
$env:GIT_CONFIG_GLOBAL = 'NUL'
