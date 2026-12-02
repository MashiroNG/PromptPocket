param(
  [string]$Version,
  [string]$Repo = 'MashiroNG/PromptPocket',
  [string]$Branch = 'main',
  [string]$ReleaseNotes,
  [switch]$SkipPush,
  [switch]$SkipRelease
)

$ErrorActionPreference = 'Stop'

function Write-Step {
  param([string]$Message)
  Write-Host ""
  Write-Host "==> $Message" -ForegroundColor Cyan
}

function Assert-Command {
  param([string]$Name)
  if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
    throw "Command not found: $Name"
  }
}

function Resolve-NodeCommand {
  $localNode = Join-Path $root '.tools\node\node.exe'
  if (Test-Path $localNode) {
    return $localNode
  }

  $envNode = $env:PROMPTPOCKET_NODE
  if ($envNode -and (Test-Path $envNode)) {
    return (Resolve-Path -LiteralPath $envNode).ProviderPath
  }

  $userNode = Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe'
  if (Test-Path $userNode) {
    return $userNode
  }

  $nodeCommand = Get-Command node -ErrorAction SilentlyContinue
  if ($nodeCommand) {
    return $nodeCommand.Source
  }

  throw 'Node.js was not found. Install Node.js, set PROMPTPOCKET_NODE, or place node.exe at .tools\node\node.exe.'
}

function Invoke-Checked {
  param(
    [string]$FilePath,
    [string[]]$Arguments
  )
  & $FilePath @Arguments
  if ($LASTEXITCODE -ne 0) {
    throw "Command failed: $FilePath $($Arguments -join ' ')"
  }
}

function Assert-ReleaseBranch {
  param([string]$Git, [string]$BranchRef, [string]$Commit)
  $refs = & $Git for-each-ref '--format=%(refname) %(objectname)' -- $BranchRef
  if ($LASTEXITCODE -ne 0) {
    throw "Unable to enumerate local branch: $BranchRef"
  }
  $branchCommit = foreach ($ref in $refs) {
    $name, $objectName = $ref -split ' ', 2
    if ($name -ceq $BranchRef) {
      $objectName
      break
    }
  }
  if (-not $branchCommit) {
    throw "Unable to resolve local branch: $BranchRef"
  }
  if ($branchCommit -ne $Commit) {
    throw "Local branch $BranchRef ($branchCommit) does not match the release commit ($Commit)."
  }
}

$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$node = Resolve-NodeCommand
$gitCommand = Get-Command git -ErrorAction SilentlyContinue
if (-not $gitCommand) {
  $fallbackGit = 'C:\Program Files\Git\cmd\git.exe'
  if (Test-Path $fallbackGit) {
    $git = $fallbackGit
  } else {
    throw 'Git was not found. Please install Git first.'
  }
} else {
  $git = $gitCommand.Source
}

Write-Step 'Check working tree'
$status = & $git status --porcelain
if ($LASTEXITCODE -ne 0) {
  throw 'Unable to read Git status.'
}
if ($status) {
  throw "Working tree has uncommitted changes. Commit them before releasing.`n$status"
}

Write-Step 'Resolve release commit'
$commit = & $git rev-parse --verify HEAD
if ($LASTEXITCODE -ne 0) {
  throw 'Unable to resolve Git HEAD.'
}
if (-not $SkipPush) {
  $branchRef = if ($Branch.StartsWith('refs/heads/')) { $Branch } else { "refs/heads/$Branch" }
  Assert-ReleaseBranch -Git $git -BranchRef $branchRef -Commit $commit
}

Write-Step 'Archive release commit for verification'
$temp = Join-Path $root ([IO.Path]::GetRandomFileName())
New-Item -ItemType Directory -Path $temp | Out-Null
try {
  $archivePath = Join-Path $temp 'release.zip'
  $snapshot = Join-Path $temp 'snapshot'
  Invoke-Checked -FilePath $git -Arguments @('archive', '--format=zip', "--output=$archivePath", $commit)
  Expand-Archive -LiteralPath $archivePath -DestinationPath $snapshot

  Write-Step 'Read and validate archived version'
  $manifest = Get-Content -Raw -Encoding UTF8 (Join-Path $snapshot 'manifest.json') | ConvertFrom-Json
  $manifestVersion = [string]$manifest.version
  if ($manifestVersion -notmatch '^[0-9]+\.[0-9]+\.[0-9]+\z') {
    throw "manifest.json version must use x.y.z format. Current value: $manifestVersion"
  }
  if ($Version -and $Version -ne $manifestVersion) {
    throw "manifest.json version mismatch: version=$manifestVersion, expected=$Version"
  }
  $tag = "v$manifestVersion"
  $zipName = "PromptPocket-v$manifestVersion.zip"
  $zipPath = Join-Path $root $zipName
  Write-Host "Version: $manifestVersion"

  Write-Step 'Verify archived snapshot'
  Push-Location -LiteralPath $snapshot
  try {
    Invoke-Checked -FilePath $node -Arguments @('tests/run.js')
  } finally {
    Pop-Location
  }

  Write-Step 'Validate Git tag'
  $existingLocalTag = Invoke-Checked -FilePath $git -Arguments @('tag', '--list', $tag)
  if ($existingLocalTag) {
    throw "Local tag already exists: $tag"
  }
  $existingRemoteTag = Invoke-Checked -FilePath $git -Arguments @('ls-remote', '--tags', 'origin', $tag)
  if ($existingRemoteTag) {
    throw "Remote tag already exists: $tag"
  }

  if (-not $SkipPush) {
    Assert-ReleaseBranch -Git $git -BranchRef $branchRef -Commit $commit
  }

  Write-Step 'Keep verified release zip'
  if ([IO.File]::Exists($zipPath)) {
    [IO.File]::Replace($archivePath, $zipPath, (Join-Path $temp 'previous.zip'))
  } else {
    [IO.File]::Move($archivePath, $zipPath)
  }
} finally {
  Remove-Item -LiteralPath $temp -Recurse -Force
}
Write-Host "Created: $zipName"

Write-Step 'Create Git tag'
Invoke-Checked -FilePath $git -Arguments @('tag', '-a', $tag, '-m', "PromptPocket $tag", $commit)

if (-not $SkipPush) {
  Write-Step 'Push branch and tag'
  Invoke-Checked -FilePath $git -Arguments @('-c', 'http.version=HTTP/1.1', '-c', 'http.sslBackend=schannel', 'push', 'origin', "${commit}:$branchRef")
  Invoke-Checked -FilePath $git -Arguments @('-c', 'http.version=HTTP/1.1', '-c', 'http.sslBackend=schannel', 'push', 'origin', "refs/tags/$tag")
}

if ($SkipRelease) {
  Write-Step 'Skip GitHub Release'
  Write-Host "Tag: $tag"
  Write-Host "Zip: $zipPath"
  exit 0
}

Write-Step 'Create GitHub Release'
$credentialInput = "protocol=https`nhost=github.com`n`n"
$credentialText = $credentialInput | & $git credential fill
$credential = @{}
foreach ($line in $credentialText) {
  if ($line -match '^(.*?)=(.*)$') {
    $credential[$matches[1]] = $matches[2]
  }
}
$token = $credential['password']
if (-not $token) {
  throw 'No GitHub credential was found in Git Credential Manager.'
}

$headers = @{
  Authorization = "Bearer $token"
  Accept = 'application/vnd.github+json'
  'X-GitHub-Api-Version' = '2022-11-28'
  'User-Agent' = 'PromptPocket-release-script'
}
$changeText = if ($ReleaseNotes) {
  $ReleaseNotes
} else {
  '- Update PromptPocket release package.'
}

$releaseBody = @"
PromptPocket v$manifestVersion.

Changes:
$changeText

Install: download $zipName, unzip it, then choose Load unpacked on the Chrome extensions page.
"@
$payloadObject = [ordered]@{
  tag_name = $tag
  target_commitish = $commit
  name = "PromptPocket $tag"
  body = $releaseBody
  draft = $false
  prerelease = $false
  generate_release_notes = $false
}
$payload = $payloadObject | ConvertTo-Json -Depth 5 -Compress
$payloadBytes = [System.Text.Encoding]::UTF8.GetBytes($payload)
$release = Invoke-RestMethod -Method Post -Uri "https://api.github.com/repos/$Repo/releases" -Headers $headers -Body $payloadBytes -ContentType 'application/json; charset=utf-8'

Write-Step 'Upload release zip'
$uploadUrl = ($release.upload_url -replace '\{.*$', '') + '?name=' + [uri]::EscapeDataString($zipName)
$asset = Invoke-RestMethod -Method Post -Uri $uploadUrl -Headers $headers -ContentType 'application/zip' -InFile $zipPath

Write-Step 'Release complete'
[pscustomobject]@{
  Version = $manifestVersion
  Tag = $tag
  Zip = $zipPath
  ReleaseUrl = $release.html_url
  AssetUrl = $asset.browser_download_url
} | Format-List
