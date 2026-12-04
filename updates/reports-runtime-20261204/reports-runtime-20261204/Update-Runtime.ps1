param(
  [Parameter(Mandatory = $true)][string]$ApiRoot,
  [ValidateSet('Validate', 'Build', 'Deploy', 'Rollback')][string]$Mode = 'Validate'
)
$ErrorActionPreference = 'Stop'
$packageRoot = $PSScriptRoot
$root = (Resolve-Path -LiteralPath $ApiRoot).Path
$manifest = Get-Content -Raw -LiteralPath (Join-Path $packageRoot 'manifest.json') | ConvertFrom-Json
$preparedPath = Join-Path $packageRoot 'prepared-image.json'

function Invoke-Docker([string[]]$DockerArgs) {
  $output = & docker @DockerArgs
  if ($LASTEXITCODE -ne 0) { throw "Docker command failed: $($DockerArgs -join ' ')" }
  return $output
}
function Read-Docker([string[]]$DockerArgs) {
  return ((Invoke-Docker -DockerArgs $DockerArgs) | Out-String).Trim()
}
function Get-Hash([string]$File) { return (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash.ToLowerInvariant() }
function Write-Json([string]$File, $Value) {
  [IO.File]::WriteAllText($File, ($Value | ConvertTo-Json -Depth 8), [Text.UTF8Encoding]::new($false))
}
function Wait-Healthy {
  for ($attempt = 0; $attempt -lt 45; $attempt++) {
    $status = Read-Docker -DockerArgs @('inspect', '--format', '{{.State.Health.Status}}', 'c2coffee-api')
    if ($status -eq 'healthy') {
      foreach ($endpoint in @('/health', '/v1/health')) {
        $response = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:8080$endpoint" -TimeoutSec 10
        if ($response.StatusCode -ne 200) { throw "Health endpoint failed: $endpoint" }
      }
      return
    }
    if ($status -eq 'unhealthy') { throw 'API container is unhealthy.' }
    Start-Sleep -Seconds 2
  }
  throw 'Timed out waiting for API health.'
}

foreach ($file in $manifest.files) {
  if ((Get-Hash (Join-Path $packageRoot $file.payload)) -ne $file.updatedSha256) { throw "Package hash mismatch: $($file.payload)" }
}

Push-Location $root
try {
  if ($Mode -eq 'Rollback') {
    if (!(Test-Path -LiteralPath $preparedPath)) { throw 'Missing prepared-image.json; use the saved backup instructions.' }
    $saved = Get-Content -Raw -LiteralPath $preparedPath | ConvertFrom-Json
    if ($saved.apiRoot -ne $root) { throw 'API root differs from the saved release.' }
    if ((Get-Hash $saved.composeFile) -ne $saved.deployedConfigHash) { throw 'Compose file changed after deployment. Review it before rollback.' }
    $oldId = Read-Docker -DockerArgs @('image', 'inspect', '--format', '{{.Id}}', $saved.baseTag)
    if ($oldId -ne $saved.baseId) { throw 'Rollback image integrity mismatch.' }
    Copy-Item -LiteralPath $saved.composeBackup -Destination $saved.composeFile
    # Restore the original image reference if its tag has changed independently.
    Invoke-Docker -DockerArgs @('image', 'tag', $saved.baseTag, $saved.originalImage) | Out-Host
    $rollbackArgs = @('compose') + @($saved.composeFiles | ForEach-Object { @('-f', $_) }) + @('up', '-d', '--no-build', '--force-recreate', '--no-deps', 'c2-api')
    Invoke-Docker -DockerArgs $rollbackArgs | Out-Host
    Wait-Healthy
    Write-Host 'Rollback complete; previous image is healthy.'
    exit 0
  }

  $container = Read-Docker -DockerArgs @('compose', 'ps', '-q', 'c2-api')
  if (!$container -or $container -match '\s') { throw 'Expected exactly one running c2-api container.' }
  $baseId = Read-Docker -DockerArgs @('inspect', '--format', '{{.Image}}', $container)
  $originalImage = Read-Docker -DockerArgs @('inspect', '--format', '{{.Config.Image}}', $container)
  $labels = (Read-Docker -DockerArgs @('inspect', '--format', '{{json .Config.Labels}}', $container)) | ConvertFrom-Json
  $configFilesRaw = $labels.'com.docker.compose.project.config_files'
  if (!$configFilesRaw) { throw 'The running container has no Compose configuration-file label.' }
  $composeFiles = @($configFilesRaw.Split(',') | ForEach-Object { (Resolve-Path -LiteralPath $_.Trim()).Path })
  if (!$composeFiles.Count) { throw 'Cannot identify the active Compose files.' }
  $composeArgs = @('compose') + @($composeFiles | ForEach-Object { @('-f', $_) })
  $effective = (Read-Docker -DockerArgs ($composeArgs + @('config', '--format', 'json'))) | ConvertFrom-Json
  if ($effective.services.'c2-api'.image -ne $originalImage) { throw 'Configured image differs from the running image. Review before continuing.' }
  $applicationChanges = @(Invoke-Docker -DockerArgs @('diff', $container) | Where-Object { $_ -match '^[ACD] /app/(dist|node_modules|package\.json|package-lock\.json)(/|$)' })
  if ($applicationChanges.Count -gt 0) { throw "The running container has application changes outside its base image. Preserve/review these before deriving an image: $($applicationChanges -join '; ')" }
  $hashScript = "const fs=require('fs'),c=require('crypto');for(const p of ['/app/dist/http/routes/admin-orders.js','/app/dist/http/routes/admin-menu.js'])console.log(c.createHash('sha256').update(fs.readFileSync(p)).digest('hex'));"
  $hashes = @(Invoke-Docker -DockerArgs @('exec', $container, 'node', '-e', $hashScript))
  if ($hashes.Count -ne $manifest.files.Count) { throw 'Could not read both runtime route hashes.' }
  for ($i = 0; $i -lt $manifest.files.Count; $i++) {
    if ($hashes[$i].Trim() -ne $manifest.files[$i].baseSha256) { throw "Running route differs from the supplied export: $($manifest.files[$i].runtimePath). Stop and export that file again." }
  }
  # Locate a single literal image reference. Do not rewrite or flatten YAML.
  $pattern = '(?m)^([ \t]*image:[ \t]*)([^\r\n#]+)(#[^\r\n]*)?\r?$'
  $candidates = @()
  foreach ($configFile in $composeFiles) {
    $content = [IO.File]::ReadAllText($configFile)
    $imageMatches = [regex]::Matches($content, $pattern)
    foreach ($match in $imageMatches) {
      $reference = $match.Groups[2].Value.Trim().Trim([char[]]@([char]34, [char]39))
      if ($reference -ne $originalImage) { continue }
      $suffix = if ($match.Groups[3].Success) { ' ' + $match.Groups[3].Value } else { '' }
      $candidates += [PSCustomObject]@{ file = $configFile; content = $content; index = $match.Index; length = $match.Length; prefix = $match.Groups[1].Value; suffix = $suffix; carriageReturn = $match.Value.EndsWith("`r") }
    }
  }
  if ($candidates.Count -ne 1) { throw 'Cannot safely locate exactly one literal API image reference in the active Compose files. No configuration changed; send the active Compose filenames for review.' }
  $candidate = $candidates[0]
  Write-Host "Running image: $originalImage"
  Write-Host 'Both runtime route hashes match the supplied exports.'
  Write-Host "Image configuration file: $($candidate.file)"
  if ($Mode -eq 'Validate') { Write-Host 'Validation passed. No files, images, or containers changed.'; exit 0 }

  if ($Mode -eq 'Build') {
    if (Test-Path -LiteralPath $preparedPath) { throw 'This package already has prepared-image.json. Keep it for deployment/rollback; use a fresh extracted folder to prepare another build.' }
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
    $baseTag = "c2coffee-reports-base:$stamp"
    $newImage = "c2coffee-reports:runtime-$stamp"
    $backup = Join-Path (Split-Path $root -Parent) "reports-runtime-backup-$stamp"
    New-Item -ItemType Directory -Path $backup | Out-Null
    $composeBackup = Join-Path $backup 'original-image-config.yml'
    Copy-Item -LiteralPath $candidate.file -Destination $composeBackup
    Invoke-Docker -DockerArgs @('image', 'tag', $baseId, $baseTag) | Out-Host
    Invoke-Docker -DockerArgs @('build', '--pull=false', '--network=none', '--build-arg', "BASE_IMAGE=$baseTag", '-t', $newImage, $packageRoot) | Out-Host
    $newId = Read-Docker -DockerArgs @('image', 'inspect', '--format', '{{.Id}}', $newImage)
    if ($newId -eq $baseId) { throw 'Build did not produce an updated image.' }
    $builtHashes = @(Invoke-Docker -DockerArgs @('run', '--rm', '--network', 'none', '--entrypoint', 'node', $newImage, '-e', $hashScript))
    if ($builtHashes.Count -ne $manifest.files.Count) { throw 'Could not verify both files in the built image.' }
    for ($i = 0; $i -lt $manifest.files.Count; $i++) {
      if ($builtHashes[$i].Trim() -ne $manifest.files[$i].updatedSha256) { throw "Built image file mismatch: $($manifest.files[$i].runtimePath)" }
    }
    $saved = [PSCustomObject]@{ apiRoot = $root; baseId = $baseId; baseTag = $baseTag; originalImage = $originalImage; newImage = $newImage; newId = $newId; composeFile = $candidate.file; composeFiles = $composeFiles; composeBackup = $composeBackup; originalConfigHash = Get-Hash $candidate.file; deployedConfigHash = ''; backupFolder = $backup }
    Write-Json -File $preparedPath -Value $saved
    Write-Json -File (Join-Path $backup 'prepared-image.json') -Value $saved
    Write-Host "Build complete: $newImage"
    Write-Host "Rollback backup: $backup"
    Write-Host 'Running API unchanged. Next: run this script with -Mode Deploy.'
    exit 0
  }

  if (!(Test-Path -LiteralPath $preparedPath)) { throw 'Run -Mode Build successfully before deploying.' }
  $saved = Get-Content -Raw -LiteralPath $preparedPath | ConvertFrom-Json
  if ($saved.apiRoot -ne $root -or $saved.baseId -ne $baseId -or $saved.composeFile -ne $candidate.file) { throw 'Running API or configuration changed since the build.' }
  if ((Get-Hash $candidate.file) -ne $saved.originalConfigHash) { throw 'Compose file changed since the build.' }
  if ((Read-Docker -DockerArgs @('image', 'inspect', '--format', '{{.Id}}', $saved.newImage)) -ne $saved.newId) { throw 'Prepared image tag no longer matches the built image.' }
  $replacement = $candidate.prefix + $saved.newImage + $candidate.suffix
  if ($candidate.carriageReturn) { $replacement += "`r" }
  $updatedConfig = $candidate.content.Substring(0, $candidate.index) + $replacement + $candidate.content.Substring($candidate.index + $candidate.length)
  [IO.File]::WriteAllText($candidate.file, $updatedConfig, [Text.UTF8Encoding]::new($false))
  $saved.deployedConfigHash = Get-Hash $candidate.file
  Write-Json -File $preparedPath -Value $saved
  Write-Json -File (Join-Path $saved.backupFolder 'prepared-image.json') -Value $saved
  try {
    $resolved = (Read-Docker -DockerArgs ($composeArgs + @('config', '--format', 'json'))) | ConvertFrom-Json
    if ($resolved.services.'c2-api'.image -ne $saved.newImage) { throw 'Compose did not resolve to the prepared image.' }
  } catch {
    Copy-Item -LiteralPath $saved.composeBackup -Destination $candidate.file
    throw
  }
  Invoke-Docker -DockerArgs ($composeArgs + @('up', '-d', '--no-build', '--force-recreate', '--no-deps', 'c2-api')) | Out-Host
  Wait-Healthy
  $deployedId = Read-Docker -DockerArgs @('inspect', '--format', '{{.Image}}', 'c2coffee-api')
  if ($deployedId -ne $saved.newId) { throw 'Running image does not match the prepared image.' }
  Write-Host "Deployed and healthy: $($saved.newImage)"
  Write-Host "Rollback backup: $($saved.backupFolder)"
} catch {
  Write-Warning 'Step failed. Do not rerun the earlier source Deploy.ps1. If deployment changed the image, use -Mode Rollback with this package.'
  throw
} finally { Pop-Location }
