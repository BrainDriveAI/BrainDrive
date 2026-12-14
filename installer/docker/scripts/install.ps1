param(
  [ValidateSet("prod", "local", "dev")]
  [string]$Mode = "local"
)

$ErrorActionPreference = "Stop"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$rootDir = Split-Path -Parent $scriptDir
Set-Location $rootDir
. "$scriptDir/browser-helper.ps1"
. "$scriptDir/auth-bootstrap.ps1"
. "$scriptDir/native-command.ps1"
. "$scriptDir/preserved-env.ps1"

$composeFile = "compose.local.yml"
if ($Mode -eq "prod") {
  $composeFile = "compose.prod.yml"
} elseif ($Mode -eq "dev") {
  $composeFile = "compose.dev.yml"
}

function Require-Command {
  param([string]$Name)
  if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
    throw "Missing required command: $Name"
  }
}

function Get-EnvValue {
  param([string]$Key)
  if (-not (Test-Path ".env")) {
    return ""
  }

  $line = Get-Content .env | Where-Object { $_ -match "^$([regex]::Escape($Key))=" } | Select-Object -First 1
  if (-not $line) {
    return ""
  }

  return ($line.Split("=", 2)[1]).Trim().Trim('"')
}

. "$scriptDir/release-resolution.ps1"

$restoredEnv = Restore-BrainDriveEnv -TargetPath (Join-Path $rootDir ".env")

function Set-EnvValue {
  param(
    [string]$Key,
    [string]$Value
  )

  $lines = @()
  if (Test-Path ".env") {
    $lines = Get-Content .env
  }

  $updated = $false
  for ($i = 0; $i -lt $lines.Count; $i++) {
    if ($lines[$i] -match "^$([regex]::Escape($Key))=") {
      $lines[$i] = "$Key=$Value"
      $updated = $true
      break
    }
  }

  if (-not $updated) {
    $lines += "$Key=$Value"
  }

  [System.IO.File]::WriteAllText((Join-Path $rootDir ".env"), (($lines -join "`n") + "`n"), [System.Text.UTF8Encoding]::new($false))
}

function New-MasterKey {
  $bytes = New-Object byte[] 32
  $generator = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try {
    $generator.GetBytes($bytes)
  } finally {
    $generator.Dispose()
  }
  return [Convert]::ToBase64String($bytes)
}

function Invoke-PullWithRetry {
  param([string]$ComposeFile)

  $attempts = if ($env:BRAINDRIVE_PULL_RETRIES) { [int]$env:BRAINDRIVE_PULL_RETRIES } else { 3 }
  $delay = 5

  for ($i = 1; $i -le $attempts; $i++) {
    docker compose -f $ComposeFile pull
    if ($LASTEXITCODE -eq 0) {
      return
    }
    if ($i -lt $attempts) {
      Write-Host ""
      Write-Host "Image pull failed (attempt $i/$attempts). This is usually a transient registry hiccup." -ForegroundColor Yellow
      Write-Host "Retrying in ${delay}s..." -ForegroundColor Yellow
      Start-Sleep -Seconds $delay
      $delay = $delay * 2
    }
  }

  Write-Host ""
  Write-Host "Image pull failed after $attempts attempts." -ForegroundColor Red
  Write-Host "Your .env is preserved. To resume once the network is healthy, run:" -ForegroundColor Red
  Write-Host "  ./scripts/start.ps1 $Mode" -ForegroundColor Red
  throw "docker compose pull failed after $attempts attempts."
}

Require-Command docker

try {
  Invoke-CheckedNativeCommand `
    -Command "docker" `
    -Arguments @("compose", "version") `
    -FailureMessage "Docker Compose plugin check failed" | Out-Null
} catch {
  throw "Docker Compose plugin is required (docker compose)."
}

if ((Test-Path ".env") -and -not $restoredEnv) {
  throw @"
Install stopped: .env already exists at $rootDir/.env
This installer is first-run only to protect existing account/secrets state.
Use one of these instead:
  - start:   ./scripts/start.ps1 $Mode
  - upgrade: ./scripts/upgrade.ps1 $Mode
  - reset:   ./scripts/reset-new-user.ps1 -FreshClone
"@
}

if (-not (Test-Path ".env")) {
  Copy-Item .env.example .env
  Write-Host "Created .env from .env.example"
}

$masterKey = Get-EnvValue -Key "PAA_SECRETS_MASTER_KEY_B64"
if (-not $masterKey) {
  $masterKey = New-MasterKey
  Set-EnvValue -Key "PAA_SECRETS_MASTER_KEY_B64" -Value $masterKey
  Write-Host "Generated PAA_SECRETS_MASTER_KEY_B64 and wrote it to .env"
}

if ($Mode -eq "prod") {
  Initialize-BrainDriveProdAuthBootstrap -EnvPath ".env"

  $domain = Get-EnvValue -Key "DOMAIN"
  if (-not $domain -or $domain -eq "app.example.com") {
    throw "Please set DOMAIN in .env to your real DNS hostname before prod install."
  }

}

if ($Mode -eq "dev") {
  $devSecretsVolume = if ($env:BRAINDRIVE_DEV_SECRETS_VOLUME) { $env:BRAINDRIVE_DEV_SECRETS_VOLUME } else { Get-EnvValue -Key "BRAINDRIVE_DEV_SECRETS_VOLUME" }
  if (-not $devSecretsVolume) { $devSecretsVolume = "braindrive_secrets" }
  Invoke-CheckedNativeCommand `
    -Command "docker" `
    -Arguments @("volume", "create", $devSecretsVolume) `
    -FailureMessage "Could not create the BrainDrive secrets volume" | Out-Null
  Write-Host "Building and starting developer stack using $composeFile"
  Invoke-CheckedNativeCommand `
    -Command "docker" `
    -Arguments @("compose", "-f", $composeFile, "up", "-d", "--build") `
    -FailureMessage "Could not build and start the BrainDrive developer stack"
} else {
  & "$scriptDir/fetch-release-metadata.ps1"
  Resolve-ProdImageRefsFromManifest
  Validate-ProdImageRefs

  Write-Host "Pulling images using $composeFile"
  Invoke-PullWithRetry -ComposeFile $composeFile
  Write-Host "Starting stack"
  Invoke-CheckedNativeCommand `
    -Command "docker" `
    -Arguments @("compose", "-f", $composeFile, "up", "-d") `
    -FailureMessage "Could not start the BrainDrive stack"
}

Write-Host "Current service status"
Invoke-CheckedNativeCommand `
  -Command "docker" `
  -Arguments @("compose", "-f", $composeFile, "ps") `
  -FailureMessage "Could not read the BrainDrive service status"

Write-BrainDriveAccessInfo -Mode $Mode -Prefix "Install complete."
