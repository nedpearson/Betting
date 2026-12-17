# Run from the updated checkout. The optional -Backtest makes up to 60
# additional API requests for the public sample after one access check.
[CmdletBinding()]
param([switch]$Backtest)

$ErrorActionPreference = 'Stop'
Push-Location (Split-Path -Parent $PSScriptRoot)
try {
    $version = node -p "process.versions.node.split('.')[0]"
    if ($LASTEXITCODE -ne 0 -or [int]$version -lt 24) { throw 'Install Node.js 24 or later first.' }
    $target = Join-Path $PWD '.env.local'
    if ($env:OPENAI_API_KEY) {
        Write-Host 'Using the OPENAI_API_KEY already set in this session.'
    } elseif (Test-Path -LiteralPath $target) {
        Write-Host 'Using the existing frontend/.env.local without changing it.'
    } else {
        if (Test-Path -LiteralPath '../.git') {
            git check-ignore -q .env.local
            if ($LASTEXITCODE -ne 0) { throw 'Git is not ignoring .env.local. Stopping.' }
        } elseif (-not (Select-String -LiteralPath .gitignore -Quiet -Pattern '^\*\.local$')) {
            throw 'Missing .local ignore rule. Stopping.'
        }
        $secret = Read-Host 'Paste the OpenAI project API key (hidden)' -AsSecureString
        try {
            $key = [System.Net.NetworkCredential]::new('', $secret).Password.Trim()
            if ($key -cnotmatch '^sk-[a-zA-Z0-9_-]{20,}$') { throw 'Invalid key format. No file created.' }
            $file = [IO.File]::Open($target, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
            try {
                $stream = [IO.StreamWriter]::new($file, [Text.UTF8Encoding]::new($false))
                try {
                    $stream.WriteLine("OPENAI_API_KEY=$key")
                    $stream.WriteLine('BOI_AI_REVIEW_ENABLED=true')
                } finally { $stream.Dispose() }
            } finally { $file.Dispose() }
            Write-Host 'Saved frontend/.env.local. Keep this file private.'
        } finally {
            $secret.Dispose()
            Remove-Variable key -ErrorAction SilentlyContinue
        }
    }
    node --env-file-if-exists=.env.local scripts/astra-check.mjs
    if ($LASTEXITCODE -ne 0) { throw 'Astra access check failed. No backtest requests sent.' }
    if ($Backtest) {
        node --env-file-if-exists=.env.local scripts/astra-backtest.mjs --astra scripts/sample/settled.json
        if ($LASTEXITCODE -ne 0) { throw 'Astra comparison incomplete. See the reported error and review count.' }
    }
} finally { Pop-Location }
