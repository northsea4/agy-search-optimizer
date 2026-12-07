[CmdletBinding()]
param(
  [Parameter(ValueFromRemainingArguments = $true)]
  [string[]]$ForwardArgs
)

$ErrorActionPreference = 'Stop'

$Repo = 'northsea4/agy-search-optimizer'
$Branch = if ($env:AGY_SEARCH_OPTIMIZER_BRANCH) { $env:AGY_SEARCH_OPTIMIZER_BRANCH } else { 'main' }

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error '[agy-search-optimizer] Node.js (>= 22) is required.'
  exit 1
}

$ScriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { '' }
if ($ScriptDir -and (Test-Path (Join-Path $ScriptDir 'scripts\install.mjs')) -and (Test-Path (Join-Path $ScriptDir 'dist\main.mjs'))) {
  & node (Join-Path $ScriptDir 'scripts\install.mjs') @ForwardArgs
  exit $LASTEXITCODE
}

$TempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("agy-search-optimizer-" + [System.Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $TempDir -Force | Out-Null

try {
  $ZipPath = Join-Path $TempDir 'archive.zip'
  $ArchiveUrl = "https://github.com/$Repo/archive/refs/heads/$Branch.zip"
  Write-Host "[agy-search-optimizer] Downloading $ArchiveUrl ..."
  Invoke-WebRequest -Uri $ArchiveUrl -OutFile $ZipPath -UseBasicParsing
  Expand-Archive -Path $ZipPath -DestinationPath $TempDir -Force

  $Extracted = Get-ChildItem -Path $TempDir -Directory | Select-Object -First 1
  if (-not $Extracted -or -not (Test-Path (Join-Path $Extracted.FullName 'scripts\install.mjs'))) {
    throw 'Downloaded archive does not contain scripts/install.mjs.'
  }

  & node (Join-Path $Extracted.FullName 'scripts\install.mjs') @ForwardArgs
  exit $LASTEXITCODE
}
finally {
  if (Test-Path $TempDir) {
    Remove-Item -Path $TempDir -Recurse -Force -ErrorAction SilentlyContinue
  }
}
