# Installs agentdm on Windows 10 or 11, or updates it. In PowerShell:
#   & ([scriptblock]::Create((irm https://raw.githubusercontent.com/kanchingyg/agent-dm/main/cli/install.ps1))) https://your-server
# It throws instead of using exit, which would close the window it is pasted into.
param([string]$Address = "")

& {
  param([string]$Address)
  $ErrorActionPreference = "Stop"
  $ProgressPreference = "SilentlyContinue" # the progress bar makes downloads many times slower
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

  $bunVersion = "1.4.5"
  # The baseline build runs on every 64-bit processor. From SHASUMS256.txt of the same release: a new version needs a new one.
  $bunSum = "3c081c73865e7a3453a9d514cc2ba3d699880621bcf67bb17241ff5194cb1d4b"
  $root = Join-Path $HOME ".agentdm"
  $bun = Join-Path $root "bun\bin\bun.exe"
  $bin = Join-Path $root "bin"
  $program = Join-Path $bin "agentdm.exe"
  $work = Join-Path ([IO.Path]::GetTempPath()) ("agentdm-" + [Guid]::NewGuid().ToString("N").Substring(0, 8))
  $before = @{ BUN_INSTALL = $env:BUN_INSTALL; BUN_INSTALL_CACHE_DIR = $env:BUN_INSTALL_CACHE_DIR }

  if (-not [Environment]::Is64BitOperatingSystem) { throw "agentdm: this needs a 64-bit Windows." }
  New-Item -ItemType Directory -Force $work, $bin, (Split-Path $bun) | Out-Null
  Push-Location $work
  try {
    $have = ""
    if (Test-Path $bun) { try { $have = & $bun --version } catch { $have = "" } }
    if ($have -ne $bunVersion) {
      Write-Host "Downloading Bun $bunVersion..."
      Invoke-WebRequest -UseBasicParsing "https://github.com/oven-sh/bun/releases/download/bun-v$bunVersion/bun-windows-x64-baseline.zip" -OutFile "$work\bun.zip"
      if ((Get-FileHash "$work\bun.zip" -Algorithm SHA256).Hash -ne $bunSum) { throw "agentdm: the Bun download is damaged. Run this again." }
      Expand-Archive "$work\bun.zip" $work
      Move-Item -Force "$work\bun-windows-x64-baseline\bun.exe" $bun
    }

    Write-Host "Downloading agentdm..."
    # AGENTDM_ZIP is a local file with the same layout, for testing.
    if ($env:AGENTDM_ZIP) { Copy-Item $env:AGENTDM_ZIP "$work\source.zip" }
    else { Invoke-WebRequest -UseBasicParsing "https://codeload.github.com/kanchingyg/agent-dm/zip/refs/heads/main" -OutFile "$work\source.zip" }
    Expand-Archive "$work\source.zip" $work
    Set-Location "$work\agent-dm-main\cli"

    Write-Host "Building..."
    $env:BUN_INSTALL = Join-Path $root "bun"
    $env:BUN_INSTALL_CACHE_DIR = "$work\cache"
    & $bun install --frozen-lockfile --production --silent
    if ($LASTEXITCODE) { throw "agentdm: could not get the parts it needs. Run this again." }
    # The same build as install.sh, which says why. DEV has no quotes, because Windows PowerShell drops them.
    New-Item -ItemType Directory -Force "node_modules\react-devtools-core" | Out-Null
    Set-Content "node_modules\react-devtools-core\index.js" "export default {}" -Encoding Ascii
    & $bun build --compile --minify --define process.env.DEV=false --no-compile-autoload-dotenv --no-compile-autoload-bunfig src/main.tsx --outfile "$work\agentdm.exe" | Out-Null
    if ($LASTEXITCODE) { throw "agentdm: could not build it." }
    $built = & "$work\agentdm.exe" --version
    if ($LASTEXITCODE -or -not $built) { throw "agentdm: the new version does not start on this computer, so nothing was changed." }

    # Windows does not replace a program that is running, but lets it be renamed. That is how agentdm updates itself.
    Remove-Item "$bin\*.old" -Force -ErrorAction SilentlyContinue
    if (Test-Path $program) { Move-Item $program "$program.$([Guid]::NewGuid().ToString('N')).old" }
    Move-Item "$work\agentdm.exe" $program
    Write-Host "Installed agentdm $built in $bin."

    # Read and written unexpanded, so entries like %USERPROFILE%\bin stay as they are.
    $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey("Environment")
    $path = [string]$key.GetValue("Path", "", "DoNotExpandEnvironmentNames")
    if (($path -split ";") -notcontains $bin) {
      $key.SetValue("Path", (@($path.TrimEnd(";"), $bin) -ne "" -join ";"), "ExpandString")
      [Environment]::SetEnvironmentVariable("AGENTDM_PATH_CHANGED", $null, "User") # tells open programs to read PATH again
      Write-Host "Added it to your PATH."
    }
    $key.Close()
    if (($env:Path -split ";") -notcontains $bin) { $env:Path = "$env:Path;$bin" }

    if ($Address) {
      & $program login --save-url $Address
      if ($LASTEXITCODE) { throw "agentdm is installed, but that address was not saved. Run: agentdm login" }
    }
    Write-Host "Now run: agentdm"
  } finally {
    Pop-Location
    $env:BUN_INSTALL = $before.BUN_INSTALL
    $env:BUN_INSTALL_CACHE_DIR = $before.BUN_INSTALL_CACHE_DIR
    Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
  }
} $Address
