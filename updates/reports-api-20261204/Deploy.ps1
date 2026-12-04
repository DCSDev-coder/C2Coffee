param(
  [Parameter(Mandatory = $true)][string]$ApiRoot,
  [switch]$Deploy
)
$ErrorActionPreference = 'Stop'
$packageRoot = $PSScriptRoot
$apiPath = (Resolve-Path -LiteralPath $ApiRoot).Path
$manifest = Get-Content -Raw -LiteralPath (Join-Path $packageRoot 'manifest.json') | ConvertFrom-Json

function Get-NormalizedHash([string]$Path) {
  $content = [IO.File]::ReadAllText($Path).Replace("`r`n", "`n").Replace("`r", "`n")
  $sha = [Security.Cryptography.SHA256]::Create()
  try { return ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($content)))).Replace('-', '').ToLowerInvariant() }
  finally { $sha.Dispose() }
}
function Invoke-Docker([string[]]$DockerArgs) {
  & docker @DockerArgs
  if ($LASTEXITCODE -ne 0) { throw "Docker command failed: $($DockerArgs -join ' ')" }
}

# Validate every file before changing any target.
foreach ($file in $manifest.files) {
  $target = Join-Path $apiPath $file.path
  $incoming = Join-Path (Join-Path $packageRoot 'source') $file.path
  if (!(Test-Path -LiteralPath $target -PathType Leaf)) { throw "Missing source file: $target" }
  if ((Get-NormalizedHash $incoming) -ne $file.updatedSha256) { throw "Package integrity check failed: $incoming" }
  $actual = Get-NormalizedHash $target
  if ($actual -ne $file.baseSha256 -and $actual -ne $file.updatedSha256) { throw "Server source differs from the reviewed base: $target. Review api.patch against the actual server revision; do not overwrite this file." }
}
Write-Host 'Source compatibility and package integrity checks passed.'
if (!$Deploy) { Write-Host 'Validation only. No files or containers changed.'; exit 0 }
if (!(Test-Path -LiteralPath (Join-Path $apiPath 'docker-compose.yml'))) { throw 'Missing docker-compose.yml' }

Push-Location $apiPath
try {
  $container = (& docker compose ps -q c2-api | Out-String).Trim()
  if ($LASTEXITCODE -ne 0 -or !$container) { throw 'Cannot identify the running c2-api container.' }
  $image = (& docker inspect --format '{{.Image}}' $container | Out-String).Trim()
  if ($LASTEXITCODE -ne 0 -or !$image) { throw 'Cannot identify the current API image.' }
  $stamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
  $backup = Join-Path (Split-Path $apiPath -Parent) "reports-backup-$stamp"
  $rollbackImage = "c2coffee-reports-rollback:$stamp"
  Invoke-Docker -DockerArgs @('image', 'tag', $image, $rollbackImage)
  New-Item -ItemType Directory -Path $backup | Out-Null
  foreach ($file in $manifest.files) {
    $destination = Join-Path (Join-Path $backup 'source') $file.path
    New-Item -ItemType Directory -Force -Path (Split-Path $destination -Parent) | Out-Null
    Copy-Item -LiteralPath (Join-Path $apiPath $file.path) -Destination $destination
  }
  [IO.File]::WriteAllText((Join-Path $backup 'rollback.compose.yml'), "services:`n  c2-api:`n    image: $rollbackImage`n", [Text.UTF8Encoding]::new($false))
  Write-Host "Rollback folder: $backup"
  foreach ($file in $manifest.files) {
    Copy-Item -LiteralPath (Join-Path (Join-Path $packageRoot 'source') $file.path) -Destination (Join-Path $apiPath $file.path)
  }
  Invoke-Docker -DockerArgs @('compose', 'build', 'c2-api')
  Invoke-Docker -DockerArgs @('compose', 'up', '-d', '--no-build', '--force-recreate', '--no-deps', 'c2-api')
  Invoke-Docker -DockerArgs @('compose', 'ps', 'c2-api')
  Invoke-Docker -DockerArgs @('compose', 'logs', '--tail', '50', 'c2-api')
  Write-Host 'API restarted. Verify health endpoints and the authenticated Finance/Product Report checks in README.md.'
} catch {
  Write-Warning 'Deployment did not complete. Use the printed rollback folder to restore the previous image and source; do not run migrations.'
  throw
} finally { Pop-Location }
