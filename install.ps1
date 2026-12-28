[CmdletBinding()]
param(
  [switch]$Yes,
  [switch]$NonInteractive,
  [switch]$BuildFromSource,
  [switch]$Main,
  [string]$Channel,
  [switch]$Force,
  [string]$SourceDir,
  [string]$Branch,
  [string]$InstallDir
)

$ErrorActionPreference = "Stop"

$RepoOwner = if ($env:FLINT_REPO_OWNER) { $env:FLINT_REPO_OWNER } else { "flint-md" }
$RepoName = "flint"
$RepoBranch = if ($Branch) { $Branch } elseif ($env:FLINT_BRANCH) { $env:FLINT_BRANCH } else { "main" }
$InstallChannel = if ($Main) { "main" } elseif ($Channel) { $Channel } elseif ($env:FLINT_CHANNEL) { $env:FLINT_CHANNEL } else { "release" }
$RepoArchiveUrl = "https://github.com/$RepoOwner/$RepoName/archive/refs/heads/$RepoBranch.zip"

$FlintHome = if ($InstallDir) { $InstallDir } elseif ($env:FLINT_HOME) { $env:FLINT_HOME } else { Join-Path $env:USERPROFILE ".flint" }
$FlintApp = Join-Path $FlintHome "app"
$FlintBin = Join-Path $FlintHome "bin"
$FlintVenv = Join-Path $FlintHome "venv"
$SourceCache = Join-Path $FlintHome "source"
$BuildDir = Join-Path $FlintHome ".build"

function Show-Banner {
  Write-Host ""
  Write-Host "Flint Desktop Installer v2.2.0" -ForegroundColor Cyan
  Write-Host "Local Knowledge Base & AI" -ForegroundColor DarkGray
  Write-Host ""
}


function Write-Step($Index, $Text) {
  Write-Host "[$Index/8] $Text" -ForegroundColor Cyan
}

function Write-Ok($Text) {
  Write-Host "      OK  $Text" -ForegroundColor Green
}

function Write-Warn($Text) {
  Write-Host "      WARN  $Text" -ForegroundColor Yellow
}

function Fail($Text) {
  throw "ERROR: $Text"
}

function Test-Command($Name) {
  return $null -ne (Get-Command $Name -ErrorAction SilentlyContinue)
}

function Ask-User($Prompt, $Default) {
  if ($Yes -or $NonInteractive -or ($env:FLINT_NON_INTERACTIVE -eq "1") -or ($env:CI -eq "true")) {
    Write-Host "      $Prompt [auto: $Default]" -ForegroundColor DarkGray
    return $Default -match "^[Yy]$"
  }
  $choices = if ($Default -eq "y") { "Y/n" } else { "y/N" }
  $response = Read-Host "      $Prompt [$choices]"
  if ([string]::IsNullOrWhiteSpace($response)) {
    $response = $Default
  }
  return $response -match "^[Yy]$"
}

function Copy-DirectoryContents($Source, $Destination) {
  New-Item -ItemType Directory -Force -Path $Destination | Out-Null
  $excludedNames = @("node_modules", "dist_electron", "target", ".git", ".build", "venv", "__pycache__", ".vscode", "temp_asar", "electron_log.txt")
  Get-ChildItem -Force -LiteralPath $Source | ForEach-Object {
    if ($_.Name -in $excludedNames -or $_.Name.EndsWith(".pyc")) {
      return
    }
    Copy-Item -LiteralPath $_.FullName -Destination $Destination -Recurse -Force
  }
}

Show-Banner

# Step 1: Stop Running Instances First (so both binary updates & source builds don't hit file locks)
Write-Step 1 "Checking for running Flint instances"
$flintProcs = Get-Process -Name "Flint", "flint", "flint-desktop" -ErrorAction SilentlyContinue
$runningProcs = @($flintProcs)
if ($runningProcs.Count -gt 0) {
  Write-Host "      Detected running Flint process. Gracefully stopping before update..." -ForegroundColor Yellow
  foreach ($p in $runningProcs) {
    try { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } catch {}
  }
  Start-Sleep -Seconds 1
  Write-Ok "Running instances stopped"
} else {
  Write-Ok "No conflicting processes found"
}

function Try-BinaryInstall {
  if ($BuildFromSource -or $SourceDir -or $env:FLINT_SOURCE_DIR) {
    return $false
  }

  if ($InstallChannel -eq "main") {
    Write-Step 2 "Checking for rolling main prebuilt Flint desktop binary"
    $ApiUrl = "https://api.github.com/repos/$RepoOwner/$RepoName/releases/tags/rolling-main"
  } else {
    Write-Step 2 "Checking for official pre-packaged Flint desktop binary"
    $ApiUrl = "https://api.github.com/repos/$RepoOwner/$RepoName/releases/latest"
  }
  try {
    $Release = Invoke-RestMethod -Uri $ApiUrl -Headers @{ "User-Agent" = "Flint-Installer" } -TimeoutSec 15
  } catch {
    return $false
  }

  if (-not $Release -or -not $Release.assets) {
    return $false
  }

  $ZipAsset = $Release.assets | Where-Object {
    $_.name -match '\.zip$' -and ($_.name -match 'win' -or $_.name -notmatch 'linux|mac|darwin|arm64')
  } | Select-Object -First 1

  if (-not $ZipAsset) {
    Write-Ok "No standalone Windows archive on latest release, falling back to source build"
    return $false
  }

  $LatestTag = $Release.tag_name
  $VersionKey = if ($LatestTag -eq "rolling-main" -and $Release.published_at) { "rolling-main-$($Release.published_at)" } else { $LatestTag }
  $VersionFile = Join-Path $FlintHome ".version"
  $CurrentVersion = if (Test-Path $VersionFile) { (Get-Content $VersionFile -Raw).Trim() } else { "" }
  $ExistingExe = Get-ChildItem -Path $FlintApp -Filter "*.exe" -ErrorAction SilentlyContinue | Where-Object { $_.Name -match "Flint" } | Select-Object -First 1

  if ($VersionKey -and ($CurrentVersion -eq $VersionKey) -and $ExistingExe -and (-not $Force)) {
    Write-Ok "Flint is already up to date ($VersionKey)"
    return $true
  }

  if ($CurrentVersion -and $VersionKey) {
    Write-Host "      Updating Flint ($CurrentVersion -> $VersionKey)..." -ForegroundColor Cyan
  } else {
    Write-Host "      Found standalone Windows release: $($ZipAsset.name)" -ForegroundColor Cyan
  }

  $TempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("flint-bin-" + [System.Guid]::NewGuid().ToString("N"))
  $ZipFile = Join-Path $TempDir $ZipAsset.name
  $ExtractDir = Join-Path $TempDir "extracted"
  New-Item -ItemType Directory -Force -Path $TempDir, $ExtractDir, $FlintHome, $FlintBin | Out-Null

function Download-WithProgress {
  param(
    [string]$Uri,
    [string]$OutFile,
    [string]$Label
  )
  $req = [System.Net.HttpWebRequest]::Create($Uri)
  $req.UserAgent = "Flint-Installer"
  $req.AllowAutoRedirect = $true
  $resp = $req.GetResponse()
  try {
    $totalBytes = $resp.ContentLength
    $inStream = $resp.GetResponseStream()
    $outStream = [System.IO.File]::Create($OutFile)
    try {
      $buffer = New-Object byte[] 65536
      $downloaded = 0L
      $width = 30
      $lastUpdate = [DateTime]::MinValue
      while (($read = $inStream.Read($buffer, 0, $buffer.Length)) -gt 0) {
        $outStream.Write($buffer, 0, $read)
        $downloaded += $read
        $now = [DateTime]::UtcNow
        if (($now - $lastUpdate).TotalMilliseconds -ge 100) {
          $lastUpdate = $now
          $mb = [Math]::Round($downloaded / 1MB, 1).ToString("0.0")
          if ($totalBytes -gt 0) {
            $pct = [Math]::Min(100, [int][Math]::Floor(($downloaded * 100) / $totalBytes))
            $filled = [int][Math]::Floor(($pct * $width) / 100)
            $empty = $width - $filled
            $bar = ("#" * $filled) + ("-" * $empty)
            Write-Host -NoNewline ("`r      {0}  [{1}] {2,3}%  {3} MiB" -f $Label, $bar, $pct, $mb)
          } else {
            Write-Host -NoNewline ("`r      {0}  [downloading...]  {1} MiB" -f $Label, $mb)
          }
        }
      }
      $finalMb = [Math]::Round($downloaded / 1MB, 1).ToString("0.0")
      $fullBar = "#" * $width
      Write-Host ("`r      {0}  [{1}] 100%  {2} MiB" -f $Label, $fullBar, $finalMb)
    } finally {
      $outStream.Dispose()
      $inStream.Dispose()
    }
  } finally {
    $resp.Dispose()
  }
}

  try {
    Write-Host "      Downloading $($ZipAsset.name)..."
    Download-WithProgress -Uri $ZipAsset.browser_download_url -OutFile $ZipFile -Label $ZipAsset.name
    Expand-Archive -LiteralPath $ZipFile -DestinationPath $ExtractDir -Force

    # Find Flint.exe inside extracted archive
    $ExeFile = Get-ChildItem -Path $ExtractDir -Recurse -Filter "Flint*.exe" | Select-Object -First 1
    if (-not $ExeFile) {
      $ExeFile = Get-ChildItem -Path $ExtractDir -Recurse -Filter "*.exe" | Select-Object -First 1
    }
    if (-not $ExeFile) {
      Write-Warn "No executable found in release archive, falling back to source build"
      return $false
    }

    Remove-Item -Recurse -Force -LiteralPath $FlintApp -ErrorAction SilentlyContinue
    New-Item -ItemType Directory -Force -Path $FlintApp | Out-Null
    Copy-Item -Path (Join-Path $ExeFile.DirectoryName "*") -Destination $FlintApp -Recurse -Force

    $InstalledExe = Join-Path $FlintApp $ExeFile.Name

    # Create flint.cmd launcher with subcommands
    $Launcher = Join-Path $FlintBin "flint.cmd"
    $LauncherBody = @"
@echo off
set "FLINT_HOME=$FlintHome"
set "FLINT_BIN=$FlintBin"
if /I "%~1"=="update" (
  shift
  call "%FLINT_BIN%\flint-update.cmd" %2 %3 %4 %5 %6 %7 %8 %9
  exit /b %ERRORLEVEL%
)
if /I "%~1"=="uninstall" (
  shift
  call "%FLINT_BIN%\flint-uninstall.cmd" %2 %3 %4 %5 %6 %7 %8 %9
  exit /b %ERRORLEVEL%
)
if /I "%~1"=="version" goto :show_version
if /I "%~1"=="--version" goto :show_version
if /I "%~1"=="-v" goto :show_version
if not exist "$InstalledExe" (
  echo Flint desktop binary is missing. Reinstall with: irm https://raw.githubusercontent.com/$RepoOwner/$RepoName/$RepoBranch/install.ps1 ^| iex 1>&2
  exit /b 1
)
start "" "$InstalledExe" %*
exit /b 0
:show_version
if exist "%FLINT_HOME%\.version" (
  type "%FLINT_HOME%\.version"
) else (
  echo unknown
)
exit /b 0
"@
    Set-Content -LiteralPath $Launcher -Value $LauncherBody -Encoding ASCII

    # Download updater & uninstaller scripts
    $RawBase = "https://raw.githubusercontent.com/$RepoOwner/$RepoName/$RepoBranch"
    foreach ($scriptName in @("uninstall.ps1", "uninstall.bat", "update.ps1", "update.bat")) {
      try {
        Invoke-WebRequest -Uri "$RawBase/$scriptName" -OutFile (Join-Path $FlintHome $scriptName) -ErrorAction SilentlyContinue
      } catch {}
    }

    # Create flint-update.cmd & flint-uninstall.cmd
    $UpdateLauncher = Join-Path $FlintBin "flint-update.cmd"
    Set-Content -LiteralPath $UpdateLauncher -Value @"
@echo off
set "FLINT_HOME=$FlintHome"
if exist "%FLINT_HOME%\update.ps1" (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%FLINT_HOME%\update.ps1" %*
) else (
  powershell -NoProfile -ExecutionPolicy Bypass -Command "irm $RawBase/update.ps1 | iex"
)
"@ -Encoding ASCII

    $UninstallLauncher = Join-Path $FlintBin "flint-uninstall.cmd"
    Set-Content -LiteralPath $UninstallLauncher -Value @"
@echo off
set "FLINT_HOME=$FlintHome"
if exist "%FLINT_HOME%\uninstall.bat" (
  call "%FLINT_HOME%\uninstall.bat" %*
) else if exist "%FLINT_HOME%\uninstall.ps1" (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%FLINT_HOME%\uninstall.ps1" %*
)
"@ -Encoding ASCII

    # Start Menu Shortcut
    $StartMenu = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs"
    New-Item -ItemType Directory -Force -Path $StartMenu | Out-Null
    $ShortcutFile = Join-Path $StartMenu "Flint.lnk"
    try {
      $Shell = New-Object -ComObject WScript.Shell
      $Shortcut = $Shell.CreateShortcut($ShortcutFile)
      $Shortcut.TargetPath = $InstalledExe
      $Shortcut.WorkingDirectory = $FlintApp
      $Shortcut.IconLocation = "$InstalledExe,0"
      $Shortcut.Description = "Flint local-first knowledge base with AI"
      $Shortcut.Save()
      Write-Ok "Start Menu shortcut created"
    } catch {
      Write-Warn "Could not create Start Menu shortcut."
    }

    # PATH configuration
    $UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
    if (-not $UserPath) { $UserPath = "" }
    if (-not ($UserPath.Split(";") -contains $FlintBin)) {
      $NewPath = if ($UserPath) { "$UserPath;$FlintBin" } else { $FlintBin }
      [Environment]::SetEnvironmentVariable("Path", $NewPath, "User")
      Write-Ok "Added $FlintBin to your User PATH"
    }
    if (-not ($env:PATH.Split(";") -contains $FlintBin)) {
      $env:PATH = "$FlintBin;$env:PATH"
    }

    if ($VersionKey) {
      Set-Content -LiteralPath $VersionFile -Value $VersionKey -Encoding ASCII
    }

    Write-Ok "Pre-packaged binary installed ($VersionKey)! Run 'flint-update' anytime to update."
    return $true
  } catch {
    Write-Warn "Binary install failed ($($_.Exception.Message)), falling back to source build..."
    return $false
  } finally {
    Remove-Item -Recurse -Force -LiteralPath $TempDir -ErrorAction SilentlyContinue
  }
}

if (Try-BinaryInstall) {
  exit 0
}

# Step 2/3: Check Node.js (source build fallback)
Write-Step 3 "Checking Node.js & npm environment"
if (-not (Test-Command "node")) {
  Fail "Node.js 18+ is required. Please install it from https://nodejs.org and rerun this installer."
}
if (-not (Test-Command "npm")) {
  Fail "npm is required and should be installed alongside Node.js."
}

$NodeVersion = (& node -p "process.versions.node").Trim()
$NodeMajor = [int]($NodeVersion.Split(".")[0])
if ($NodeMajor -lt 18) {
  Fail "Node.js 18+ is required. Found $NodeVersion."
}
Write-Ok "Node.js v$NodeVersion"
Write-Ok "npm v$((& npm -v).Trim())"

# Step 3: Check Rust Toolchain
Write-Step 3 "Checking Rust toolchain for Tauri build"
if (-not (Test-Command "cargo") -or -not (Test-Command "rustc")) {
  Fail "Rust (cargo/rustc) is required to build Flint from source. Install from https://rustup.rs"
}
Write-Ok "$((& rustc --version 2>&1).Trim())"
Write-Ok "$((& cargo --version 2>&1).Trim())"

# Step 4: Prepare Source
Write-Step 4 "Preparing source files"
New-Item -ItemType Directory -Force -Path $FlintHome | Out-Null
Remove-Item -Recurse -Force -LiteralPath $SourceCache -ErrorAction SilentlyContinue

$LocalSource = $null
if ($SourceDir -and (Test-Path (Join-Path $SourceDir "package.json"))) {
  $LocalSource = $SourceDir
} elseif ($env:FLINT_SOURCE_DIR -and (Test-Path (Join-Path $env:FLINT_SOURCE_DIR "package.json"))) {
  $LocalSource = $env:FLINT_SOURCE_DIR
} elseif ((Test-Path ".\package.json") -and (Test-Path ".\src") -and (Test-Path ".\src-tauri") -and ((Get-Content ".\package.json" -Raw) -match '"name"\s*:\s*"flint"')) {
  $LocalSource = (Get-Location).Path
}

if ($LocalSource) {
  Copy-DirectoryContents $LocalSource $SourceCache
  Write-Ok "Using local repository source from $LocalSource"
} else {
  $TempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("flint-install-" + [System.Guid]::NewGuid().ToString("N"))
  $Archive = Join-Path $TempDir "flint.zip"
  New-Item -ItemType Directory -Force -Path $TempDir | Out-Null
  Write-Host "      Downloading latest archive from GitHub ($RepoOwner/$RepoName branch $RepoBranch)..."
  Download-WithProgress -Uri $RepoArchiveUrl -OutFile $Archive -Label "flint-source.zip"
  Expand-Archive -LiteralPath $Archive -DestinationPath $TempDir -Force
  $Expanded = Get-ChildItem -Directory -LiteralPath $TempDir | Where-Object { $_.Name -like "$RepoName-*" } | Select-Object -First 1
  if (-not $Expanded) {
    Fail "Could not unpack the Flint source archive from GitHub."
  }
  Copy-DirectoryContents $Expanded.FullName $SourceCache
  Remove-Item -Recurse -Force -LiteralPath $TempDir -ErrorAction SilentlyContinue
  Write-Ok "Downloaded & verified $RepoOwner/$RepoName ($RepoBranch)"
}

# Step 5: Building Frontend
Write-Step 5 "Building Flint application"
Remove-Item -Recurse -Force -LiteralPath $BuildDir -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force -Path $FlintApp, $FlintBin, $BuildDir | Out-Null
Copy-DirectoryContents $SourceCache $BuildDir

Push-Location $BuildDir
try {
  # Check if prebuilt dist exists in source cache or local source
  $hasPrebuilt = (Test-Path (Join-Path $BuildDir "dist\index.html")) -or (Test-Path (Join-Path $SourceCache "dist\index.html"))
  if ($hasPrebuilt -and (-not $BuildFromSource)) {
    if (-not (Test-Path (Join-Path $BuildDir "dist\index.html"))) {
      New-Item -ItemType Directory -Force -Path (Join-Path $BuildDir "dist") | Out-Null
      Copy-Item -LiteralPath (Join-Path $SourceCache "dist\*") -Destination (Join-Path $BuildDir "dist") -Recurse -Force
    }
    Write-Ok "Reusing prebuilt bundle from source (fast-path)"
  } else {
    Write-Host "      Installing dependencies with npm..."
    if (Test-Path "package-lock.json") {
      & npm ci --loglevel=error
      if ($LASTEXITCODE -ne 0) {
        & npm install --loglevel=error
        if ($LASTEXITCODE -ne 0) { Fail "npm install failed." }
      }
    } else {
      & npm install --loglevel=error
      if ($LASTEXITCODE -ne 0) { Fail "npm install failed." }
    }
    Write-Host "      Compiling Vite singlefile bundle..."
    & npm run build
    if ($LASTEXITCODE -ne 0) { Fail "npm run build failed." }
  }
} finally {
  Pop-Location
}

if (-not (Test-Path (Join-Path $BuildDir "dist\index.html"))) {
  Fail "Build failed: dist\index.html was not created."
}
Write-Ok "Frontend build complete"

# Step 6: Building Tauri v2 Desktop Binary
Write-Step 6 "Building Tauri v2 desktop binary"
$ManifestPath = Join-Path $BuildDir "src-tauri\Cargo.toml"
Write-Host "      Compiling Rust Tauri binary (this may take a few minutes on first build)..."
& cargo build --release --manifest-path $ManifestPath --features tauri/custom-protocol
if ($LASTEXITCODE -ne 0) {
  Fail "Tauri Rust build failed."
}

$BuiltExe = Join-Path $BuildDir "src-tauri\target\release\flint.exe"
if (-not (Test-Path $BuiltExe)) {
  Fail "Tauri build did not produce $BuiltExe"
}

$TargetExe = Join-Path $FlintApp "Flint.exe"
Copy-Item -LiteralPath $BuiltExe -Destination $TargetExe -Force

$LogoIco = Join-Path $BuildDir "public\flint-logo.ico"
if (Test-Path $LogoIco) {
  Copy-Item -LiteralPath $LogoIco -Destination (Join-Path $FlintApp "icon.ico") -Force
  Copy-Item -LiteralPath $LogoIco -Destination (Join-Path $FlintApp "flint-logo.ico") -Force
}
$LogoPng = Join-Path $BuildDir "public\flint-logo.png"
if (Test-Path $LogoPng) {
  Copy-Item -LiteralPath $LogoPng -Destination (Join-Path $FlintApp "icon.png") -Force
  Copy-Item -LiteralPath $LogoPng -Destination (Join-Path $FlintApp "flint-logo.png") -Force
}

# Deploy uninstaller & updater scripts
$UninstallerPs1 = Join-Path $BuildDir "uninstall.ps1"
if (-not (Test-Path $UninstallerPs1)) { $UninstallerPs1 = Join-Path $SourceCache "uninstall.ps1" }
if (Test-Path $UninstallerPs1) {
  Copy-Item -LiteralPath $UninstallerPs1 -Destination (Join-Path $FlintHome "uninstall.ps1") -Force
}
$UninstallerBat = Join-Path $BuildDir "uninstall.bat"
if (-not (Test-Path $UninstallerBat)) { $UninstallerBat = Join-Path $SourceCache "uninstall.bat" }
if (Test-Path $UninstallerBat) {
  Copy-Item -LiteralPath $UninstallerBat -Destination (Join-Path $FlintHome "uninstall.bat") -Force
}
$UpdaterPs1 = Join-Path $BuildDir "update.ps1"
if (-not (Test-Path $UpdaterPs1)) { $UpdaterPs1 = Join-Path $SourceCache "update.ps1" }
if (Test-Path $UpdaterPs1) {
  Copy-Item -LiteralPath $UpdaterPs1 -Destination (Join-Path $FlintHome "update.ps1") -Force
}
$UpdaterBat = Join-Path $BuildDir "update.bat"
if (-not (Test-Path $UpdaterBat)) { $UpdaterBat = Join-Path $SourceCache "update.bat" }
if (Test-Path $UpdaterBat) {
  Copy-Item -LiteralPath $UpdaterBat -Destination (Join-Path $FlintHome "update.bat") -Force
}
Set-Content -LiteralPath (Join-Path $FlintHome ".version") -Value "source-$RepoBranch" -Encoding ASCII
Write-Ok "Tauri v2 desktop binary ready"

# Step 7: Creating Launchers & Shortcuts
Write-Step 7 "Creating launchers, Start Menu shortcut, and PATH"
$Launcher = Join-Path $FlintBin "flint.cmd"
$LauncherBody = @"
@echo off
set "FLINT_HOME=$FlintHome"
set "FLINT_BIN=$FlintBin"
set "FLINT_APP=$FlintApp"
if /I "%~1"=="update" (
  call "%FLINT_BIN%\flint-update.cmd" %2 %3 %4 %5 %6 %7 %8 %9
  exit /b %ERRORLEVEL%
)
if /I "%~1"=="uninstall" (
  call "%FLINT_BIN%\flint-uninstall.cmd" %2 %3 %4 %5 %6 %7 %8 %9
  exit /b %ERRORLEVEL%
)
if /I "%~1"=="version" goto :show_version
if /I "%~1"=="--version" goto :show_version
if /I "%~1"=="-v" goto :show_version
if not exist "%FLINT_APP%\Flint.exe" (
  echo Flint desktop binary is missing. Reinstall with: irm https://raw.githubusercontent.com/$RepoOwner/$RepoName/$RepoBranch/install.ps1 ^| iex 1>&2
  exit /b 1
)
start "" "%FLINT_APP%\Flint.exe" %*
exit /b 0
:show_version
if exist "%FLINT_HOME%\.version" (
  type "%FLINT_HOME%\.version"
) else (
  echo unknown
)
exit /b 0
"@
Set-Content -LiteralPath $Launcher -Value $LauncherBody -Encoding ASCII

# Create updater command wrapper
$UpdateLauncher = Join-Path $FlintBin "flint-update.cmd"
$UpdateLauncherBody = @"
@echo off
set "FLINT_HOME=$FlintHome"
if exist "%FLINT_HOME%\update.ps1" (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%FLINT_HOME%\update.ps1" %*
) else (
  powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://raw.githubusercontent.com/$RepoOwner/$RepoName/$RepoBranch/update.ps1 | iex"
)
"@
Set-Content -LiteralPath $UpdateLauncher -Value $UpdateLauncherBody -Encoding ASCII

# Create uninstaller command wrapper
$UninstallLauncher = Join-Path $FlintBin "flint-uninstall.cmd"
$UninstallLauncherBody = @"
@echo off
set "FLINT_HOME=$FlintHome"
if exist "%FLINT_HOME%\uninstall.bat" (
  call "%FLINT_HOME%\uninstall.bat" %*
) else if exist "%FLINT_HOME%\uninstall.ps1" (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%FLINT_HOME%\uninstall.ps1" %*
) else (
  echo Flint uninstaller not found at %FLINT_HOME%\uninstall.bat 1>&2
  exit /b 1
)
"@
Set-Content -LiteralPath $UninstallLauncher -Value $UninstallLauncherBody -Encoding ASCII

# Start Menu Shortcut
$StartMenu = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs"
New-Item -ItemType Directory -Force -Path $StartMenu | Out-Null
$ShortcutFile = Join-Path $StartMenu "Flint.lnk"
try {
  $Shell = New-Object -ComObject WScript.Shell
  $Shortcut = $Shell.CreateShortcut($ShortcutFile)
  $Shortcut.TargetPath = $Launcher
  $Shortcut.WorkingDirectory = $FlintBin
  $IconIco = Join-Path $FlintApp "icon.ico"
  $IconPng = Join-Path $FlintApp "icon.png"
  if (Test-Path $IconIco) {
    $Shortcut.IconLocation = "$IconIco,0"
  } elseif (Test-Path $IconPng) {
    $Shortcut.IconLocation = $IconPng
  }
  $Shortcut.Description = "Flint local-first knowledge base with AI"
  $Shortcut.Save()
  Write-Ok "Start Menu shortcut created"
} catch {
  Write-Warn "Could not create Start Menu shortcut."
}

# PATH configuration
$UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
if (-not ($UserPath.Split(";") -contains $FlintBin)) {
  [Environment]::SetEnvironmentVariable("Path", "$UserPath;$FlintBin", "User")
  Write-Ok "Added $FlintBin to your User PATH"
} else {
  Write-Ok "PATH already contains $FlintBin"
}

# Also update current PowerShell session PATH so user can run 'flint' immediately
if (-not ($env:PATH.Split(";") -contains $FlintBin)) {
  $env:PATH = "$FlintBin;$env:PATH"
  Write-Ok "Updated current session PATH. 'flint' command is immediately ready!"
}

# Cleanup temporary build directory
Remove-Item -Recurse -Force -LiteralPath $BuildDir -ErrorAction SilentlyContinue

Write-Host ""
Write-Host "Flint Installed Successfully!" -ForegroundColor Green
Write-Host ""
Write-Host "  Launch Flint:" -ForegroundColor White
Write-Host "    - From Start Menu: Search for 'Flint'"
Write-Host "    - From Terminal:   flint"
Write-Host "    - Direct Launcher: $Launcher"
Write-Host ""
Write-Host "  To uninstall anytime:" -ForegroundColor White
Write-Host "    - Terminal Command: flint-uninstall"
Write-Host "    - Direct Script:    $FlintHome\uninstall.bat"
Write-Host ""
