# OnethyCode - Instalador Unificado (Terminal + Desktop Producao) para Windows
param(
  [switch]$SkipCli,
  [switch]$SkipDesktop,
  [switch]$SkipDeps,
  [switch]$BuildDesktop,
  [switch]$BuildInstaller,
  [ValidateSet("prod", "beta", "dev")]
  [string]$Channel = "prod"
)

$ErrorActionPreference = "Stop"
try {
  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
  $OutputEncoding = [System.Text.Encoding]::UTF8
} catch {}

if ([string]::IsNullOrWhiteSpace($PSScriptRoot)) {
  Write-Error "Este instalador precisa ser executado do checkout local. Use git clone, bun install --frozen-lockfile e depois .\\install.ps1."
  exit 1
}
$currentDir = [System.IO.Path]::GetFullPath($PSScriptRoot)
$targetDir = "$env:LOCALAPPDATA\Microsoft\WindowsApps"

# Do not save an invalid checkout into the global launcher. A relocated or
# copied install.ps1 may otherwise create a shortcut that can never start.
$requiredFiles = @(
  "bin\onethy.js",
  "bin\omni-runtime.js",
  "packages\cli\src\index.ts",
  "package.json"
)
foreach ($relative in $requiredFiles) {
  $required = Join-Path $currentDir $relative
  if (-not (Test-Path -LiteralPath $required -PathType Leaf)) {
    Write-Host "[ERROR] This is not a complete OnethyCode source checkout: $currentDir" -ForegroundColor Red
    Write-Host "[ERROR] Missing $relative. Run install.ps1 from the repository containing bin\onethy.js." -ForegroundColor Red
    exit 1
  }
}

Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "  OnethyCode - Instalador Unificado ($Channel)" -ForegroundColor Cyan
Write-Host "  Terminal CLI + Desktop App de Producao" -ForegroundColor Cyan
Write-Host "==========================================================" -ForegroundColor Cyan

function Refresh-SessionPath {
  $machinePath = [Environment]::GetEnvironmentVariable("Path", "Machine")
  $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
  $extraDirs = @(
    "C:\Program Files\nodejs",
    (Join-Path $env:USERPROFILE ".bun\bin"),
    (Join-Path $env:LOCALAPPDATA "omnicode\bin")
  ) | Where-Object { -not [string]::IsNullOrWhiteSpace($_) -and (Test-Path -LiteralPath $_ -PathType Container) }

  $parts = @()
  foreach ($segment in (($extraDirs -join ";"), $userPath, $machinePath, $env:Path) -split ";") {
    $trimmed = $segment.Trim()
    if (-not [string]::IsNullOrWhiteSpace($trimmed) -and ($parts -notcontains $trimmed)) {
      $parts += $trimmed
    }
  }
  $env:Path = $parts -join ";"
}

function Resolve-NodeCommand {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd -and (Test-Path -LiteralPath $cmd.Source -PathType Leaf)) {
    return $cmd.Source
  }
  $fallback = "C:\Program Files\nodejs\node.exe"
  if (Test-Path -LiteralPath $fallback -PathType Leaf) {
    return $fallback
  }
  return $null
}

function Get-NodeMajor([string]$NodeExe) {
  if (-not $NodeExe) { return 0 }
  try {
    $out = & $NodeExe -p "Number(process.versions.node.split('.')[0])" 2>$null
    if ($LASTEXITCODE -eq 0 -and ($out -match '^\d+$')) {
      return [int]$out
    }
  } catch {}
  return 0
}

function Install-LatestNodeLts {
  Write-Host "[OnethyCode] Instalando Node.js LTS (v20+) mais recente..." -ForegroundColor Cyan
  $winget = Get-Command winget -ErrorAction SilentlyContinue
  if ($winget) {
    try {
      & $winget.Source install --id OpenJS.NodeJS.LTS -e --accept-package-agreements --accept-source-agreements --silent
      Refresh-SessionPath
      $installed = Resolve-NodeCommand
      if ((Get-NodeMajor $installed) -ge 20) {
        Write-Host "[OK] Node.js LTS instalado via winget." -ForegroundColor Green
        return
      }
    } catch {
      Write-Warning "Instalacao do Node.js via winget falhou ($_); tentando instalador oficial..."
    }
  }

  $arch = if ([Environment]::Is64BitOperatingSystem -and ($env:PROCESSOR_ARCHITECTURE -eq "ARM64" -or $env:PROCESSOR_ARCHITEW6432 -eq "ARM64")) {
    "arm64"
  } else {
    "x64"
  }
  $releases = Invoke-RestMethod -Uri "https://nodejs.org/dist/index.json" -UseBasicParsing
  $lts = $releases | Where-Object { $_.lts -and $_.lts -ne $false } | Select-Object -First 1
  if (-not $lts -or -not $lts.version) {
    throw "Nao foi possivel localizar a versao LTS mais recente em nodejs.org."
  }
  $versionTag = [string]$lts.version
  $msiUrl = "https://nodejs.org/dist/$versionTag/node-$versionTag-$arch.msi"
  $msiPath = Join-Path $env:TEMP "onethy-node-$versionTag-$arch.msi"
  Write-Host "[OnethyCode] Baixando Node.js $versionTag ($arch)..." -ForegroundColor Cyan
  try {
    Invoke-WebRequest -Uri $msiUrl -OutFile $msiPath -UseBasicParsing
    $msiProc = Start-Process -FilePath "msiexec.exe" -ArgumentList @("/i", "`"$msiPath`"", "/qb", "/norestart") -Wait -PassThru
    if ($msiProc.ExitCode -ne 0 -and $msiProc.ExitCode -ne 3010) {
      throw "msiexec saiu com codigo $($msiProc.ExitCode)"
    }
  } finally {
    if (Test-Path -LiteralPath $msiPath) { Remove-Item -LiteralPath $msiPath -Force -ErrorAction SilentlyContinue }
  }
  Refresh-SessionPath
}

function Resolve-BunExecutable([string]$NodeExe) {
  if (-not $env:BUN_BIN) {
    $bunCmd = Get-Command bun -ErrorAction SilentlyContinue
    if ($bunCmd) {
      if ($bunCmd.Source.EndsWith(".exe", [System.StringComparison]::OrdinalIgnoreCase)) {
        $env:BUN_BIN = $bunCmd.Source
      } else {
        $npmBun = Join-Path (Split-Path $bunCmd.Source -Parent) "node_modules\bun\bin\bun.exe"
        if (Test-Path -LiteralPath $npmBun -PathType Leaf) {
          $env:BUN_BIN = $npmBun
        }
      }
    }
  }
  if (-not $env:BUN_BIN -and $env:USERPROFILE) {
    $userBun = Join-Path $env:USERPROFILE ".bun\bin\bun.exe"
    if (Test-Path -LiteralPath $userBun -PathType Leaf) {
      $env:BUN_BIN = $userBun
    }
  }
  if (-not $env:BUN_BIN -and $env:APPDATA) {
    $globalNpmBun = Join-Path $env:APPDATA "npm\node_modules\bun\bin\bun.exe"
    if (Test-Path -LiteralPath $globalNpmBun -PathType Leaf) {
      $env:BUN_BIN = $globalNpmBun
    }
  }

  $runtimePath = Join-Path $currentDir "bin\omni-runtime.js"
  $resolverScriptPath = Join-Path $env:TEMP "omnicode-resolve-bun-$PID.mjs"
  $resolverScript = @'
import { pathToFileURL } from "node:url"
const { findBun } = await import(pathToFileURL(process.argv[2]).href)
const bun = findBun()
if (!bun) process.exitCode = 1
else process.stdout.write(bun)
'@
  [System.IO.File]::WriteAllText($resolverScriptPath, $resolverScript, [System.Text.UTF8Encoding]::new($false))
  try {
    $resolved = & $NodeExe $resolverScriptPath $runtimePath 2>$null
    if ($LASTEXITCODE -eq 0 -and -not [string]::IsNullOrWhiteSpace($resolved) -and (Test-Path -LiteralPath $resolved -PathType Leaf)) {
      return $resolved.Trim()
    }
  } finally {
    Remove-Item -LiteralPath $resolverScriptPath -Force -ErrorAction SilentlyContinue
  }
  return $null
}

function Install-LatestBun {
  Write-Host "[OnethyCode] Instalando a versao mais recente do Bun..." -ForegroundColor Cyan
  $scriptText = Invoke-RestMethod -Uri "https://bun.sh/install.ps1" -UseBasicParsing
  Invoke-Expression $scriptText
  Refresh-SessionPath
  $userBun = Join-Path $env:USERPROFILE ".bun\bin\bun.exe"
  if (Test-Path -LiteralPath $userBun -PathType Leaf) {
    $env:BUN_BIN = $userBun
  }
}

Refresh-SessionPath

$nodePath = Resolve-NodeCommand
$nodeMajor = Get-NodeMajor $nodePath
if ((-not $nodePath -or $nodeMajor -lt 20) -and -not $SkipDeps) {
  Install-LatestNodeLts
  $nodePath = Resolve-NodeCommand
  $nodeMajor = Get-NodeMajor $nodePath
}
if (-not $nodePath) {
  Write-Host "[ERRO] Node.js nao foi encontrado no PATH. Instale o Node.js v20+ antes de continuar." -ForegroundColor Red
  exit 1
}
if ($nodeMajor -lt 20) {
  Write-Host "[ERRO] Node.js v20+ e necessario. Versao encontrada: $nodeMajor" -ForegroundColor Red
  exit 1
}
Write-Host "[OK] Node.js v$nodeMajor encontrado em: $nodePath" -ForegroundColor Green

$bunPath = Resolve-BunExecutable $nodePath
if (-not $bunPath -and -not $SkipDeps) {
  Install-LatestBun
  $bunPath = Resolve-BunExecutable $nodePath
}
if ([string]::IsNullOrWhiteSpace($bunPath)) {
  Write-Host "[ERRO] Bun nao foi encontrado. Instale o Bun ou defina BUN_BIN com o caminho absoluto do executavel." -ForegroundColor Red
  exit 1
}

& $bunPath --version *> $null
if ($LASTEXITCODE -ne 0) {
  Write-Host "[ERRO] O executavel Bun resolvido nao pode ser executado: $bunPath" -ForegroundColor Red
  exit 1
}
Write-Host "[OK] Bun encontrado em: $bunPath" -ForegroundColor Green

if (-not $SkipDeps -and -not (Get-Command git -ErrorAction SilentlyContinue)) {
  $winget = Get-Command winget -ErrorAction SilentlyContinue
  if ($winget) {
    Write-Host "[OnethyCode] Git nao encontrado; instalando Git automaticamente via winget..." -ForegroundColor Cyan
    try {
      & $winget.Source install --id Git.Git -e --accept-package-agreements --accept-source-agreements --silent
      Refresh-SessionPath
    } catch {
      Write-Warning "Nao foi possivel instalar o Git automaticamente: $_"
    }
  }
}

$dependencies = @(
  (Join-Path $currentDir "node_modules"),
  (Join-Path $currentDir "packages\cli\node_modules")
)
if ($dependencies | Where-Object { -not (Test-Path -LiteralPath $_ -PathType Container) }) {
  if ($SkipDeps) {
    Write-Host "[ERRO] Dependencias do OnethyCode ausentes. Execute 'bun install' em $currentDir antes de instalar." -ForegroundColor Red
    exit 1
  }
  Write-Host "[OnethyCode] Instalando dependencias do projeto com Bun..." -ForegroundColor Cyan
  Push-Location -LiteralPath $currentDir
  try {
    & $bunPath install --frozen-lockfile
    if ($LASTEXITCODE -ne 0) {
      Write-Host "[OnethyCode] Repetindo 'bun install'..." -ForegroundColor Yellow
      & $bunPath install
      if ($LASTEXITCODE -ne 0) {
        Write-Host "[ERRO] Falha ao instalar dependencias do OnethyCode com Bun." -ForegroundColor Red
        exit 1
      }
    }
  } finally {
    Pop-Location
  }
}

$onethyCmd = Join-Path $targetDir "onethy.cmd"
$onethyCodeCmd = Join-Path $targetDir "onethy-code.cmd"
$omniCmd = Join-Path $targetDir "omni.cmd"
$omnicodeCmd = Join-Path $targetDir "omnicode.cmd"
$launcherPs1 = Join-Path $targetDir "onethy.ps1"
$launcherMjs = Join-Path $targetDir "onethy-launcher.mjs"
$configPath = Join-Path $targetDir "onethy-config.json"

$cmdContent = @"
@echo off
if exist "$nodePath" (
  "$nodePath" "%~dp0onethy-launcher.mjs" %*
  exit /b %ERRORLEVEL%
)
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0onethy.ps1" %*
exit /b %ERRORLEVEL%
"@
$launcherMjsContent = @'
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const root = path.dirname(fileURLToPath(import.meta.url))
const configPath = path.join(root, "onethy-config.json")
const required = ["bin/onethy.js", "bin/omni-runtime.js", "packages/cli/src/index.ts", "install.ps1"]

function isCheckout(directory) {
  if (!directory || typeof directory !== "string") return false
  try {
    const full = path.resolve(directory)
    return required.every((relative) => fs.statSync(path.join(full, relative)).isFile())
  } catch {
    return false
  }
}

function findCheckout(savedPath) {
  if (!savedPath || typeof savedPath !== "string") return undefined
  let current = path.resolve(savedPath)
  for (let depth = 0; depth < 8; depth += 1) {
    for (const candidate of [current, path.join(current, "onethy-code")]) {
      if (isCheckout(candidate)) return path.resolve(candidate)
    }
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return undefined
}

if (!fs.existsSync(configPath)) {
  console.error("[OnethyCode] Missing global launcher configuration. Re-run install.ps1 from the OnethyCode source folder.")
  process.exit(1)
}

let config
try {
  config = JSON.parse(fs.readFileSync(configPath, "utf8").replace(/^\uFEFF/, ""))
} catch {
  console.error("[OnethyCode] Launcher configuration is unreadable. Re-run install.ps1 from the OnethyCode source folder.")
  process.exit(1)
}

let checkout = typeof config?.checkout === "string" ? config.checkout : ""
if (!isCheckout(checkout)) {
  checkout = findCheckout(checkout)
  if (!checkout) {
    console.error("[OnethyCode] The saved checkout path is no longer valid. Open the folder containing bin\\onethy.js and run .\\install.ps1 again.")
    process.exit(1)
  }
  console.log(`[OnethyCode] Repaired stale checkout path: ${checkout}`)
  config.checkout = checkout
  const temporary = `${configPath}.${process.pid}.tmp`
  try {
    fs.writeFileSync(temporary, JSON.stringify(config), "utf8")
    fs.renameSync(temporary, configPath)
  } catch {
    console.error("[OnethyCode] Warning: path repaired for this launch only; re-run install.ps1 to persist it.")
  } finally {
    try {
      if (fs.existsSync(temporary)) fs.unlinkSync(temporary)
    } catch {}
  }
}

await import(pathToFileURL(path.join(checkout, "bin", "onethy.js")).href)
'@
$launcherContent = @'
$ErrorActionPreference = "Stop"
$configPath = Join-Path $PSScriptRoot "onethy-config.json"

function Test-OnethyCheckout([string]$directory) {
  if ([string]::IsNullOrWhiteSpace($directory)) { return $false }
  try {
    $directory = [System.IO.Path]::GetFullPath($directory)
    foreach ($relative in @("bin\onethy.js", "bin\omni-runtime.js", "packages\cli\src\index.ts", "install.ps1")) {
      if (-not (Test-Path -LiteralPath (Join-Path $directory $relative) -PathType Leaf)) {
        return $false
      }
    }
    return $true
  } catch {
    return $false
  }
}

function Find-OnethyCheckout([string]$savedPath) {
  if ([string]::IsNullOrWhiteSpace($savedPath)) { return $null }
  try {
    $current = [System.IO.Path]::GetFullPath($savedPath)
  } catch {
    return $null
  }
  # Repair historical paths such as <root>\onethy-code\onethy-code.
  # Only search around the original configured path; never execute a random
  # onethy-code directory found in the user's current working directory.
  for ($depth = 0; $depth -lt 8; $depth++) {
    foreach ($candidate in @($current, (Join-Path $current "onethy-code"))) {
      if (Test-OnethyCheckout $candidate) {
        return [System.IO.Path]::GetFullPath($candidate)
      }
    }
    $parent = [System.IO.Directory]::GetParent($current)
    if ($null -eq $parent) { break }
    $current = $parent.FullName
  }
  return $null
}

if (-not (Test-Path -LiteralPath $configPath -PathType Leaf)) {
  [Console]::Error.WriteLine("[OnethyCode] Missing global launcher configuration. Re-run install.ps1 from the OnethyCode source folder.")
  exit 1
}

try {
  $config = Get-Content -LiteralPath $configPath -Raw -Encoding UTF8 | ConvertFrom-Json
} catch {
  [Console]::Error.WriteLine("[OnethyCode] Launcher configuration is unreadable. Re-run install.ps1 from the OnethyCode source folder.")
  exit 1
}

$checkout = [string]$config.checkout
if (-not (Test-OnethyCheckout $checkout)) {
  $checkout = Find-OnethyCheckout $checkout
  if (-not $checkout) {
    [Console]::Error.WriteLine("[OnethyCode] The saved checkout path is no longer valid. Open the folder containing bin\onethy.js and run .\install.ps1 again.")
    exit 1
  }
  [Console]::Out.WriteLine("[OnethyCode] Repaired stale checkout path: $checkout")
  $config.checkout = $checkout
  $temporary = "$configPath.$PID.tmp"
  try {
    $serialized = ConvertTo-Json -InputObject $config -Depth 8 -Compress
    [System.IO.File]::WriteAllText($temporary, $serialized, [System.Text.UTF8Encoding]::new($false))
    Move-Item -LiteralPath $temporary -Destination $configPath -Force
  } catch {
    [Console]::Error.WriteLine("[OnethyCode] Warning: path repaired for this launch only; re-run install.ps1 to persist it.")
  } finally {
    if (Test-Path -LiteralPath $temporary) { Remove-Item -LiteralPath $temporary -Force }
  }
}

$nodePath = [string]$config.nodePath
if (-not $nodePath -or -not (Test-Path -LiteralPath $nodePath -PathType Leaf)) {
  $nodeCommand = Get-Command node -ErrorAction SilentlyContinue
  if (-not $nodeCommand) {
    [Console]::Error.WriteLine("[OnethyCode] Node.js was not found. Reinstall Node.js, then run install.ps1 again.")
    exit 1
  }
  $nodePath = $nodeCommand.Source
}
& $nodePath (Join-Path $checkout "bin\onethy.js") @args
exit $LASTEXITCODE
'@
$configContent = [ordered]@{ nodePath = $nodePath; checkout = $currentDir } | ConvertTo-Json -Compress

if (-not $SkipCli) {
  New-Item -ItemType Directory -Path $targetDir -Force | Out-Null
  Set-Content -Path $launcherPs1 -Value $launcherContent -Encoding ASCII
  [System.IO.File]::WriteAllText($launcherMjs, $launcherMjsContent, [System.Text.UTF8Encoding]::new($false))
  [System.IO.File]::WriteAllText($configPath, $configContent, [System.Text.UTF8Encoding]::new($false))
  Set-Content -Path $onethyCmd -Value $cmdContent -Encoding ASCII
  Set-Content -Path $onethyCodeCmd -Value $cmdContent -Encoding ASCII
  Set-Content -Path $omniCmd -Value $cmdContent -Encoding ASCII
  Set-Content -Path $omnicodeCmd -Value $cmdContent -Encoding ASCII

  Write-Host "[OK] Comandos 'onethy', 'onethy-code', 'omni' e 'omnicode' instalados em: $targetDir" -ForegroundColor Green
}

$desktopAppSource = Join-Path $currentDir "dist\desktop\app"
$desktopExeCandidate = Join-Path $desktopAppSource "OnethyCode.exe"
$installerBuilder = Join-Path $currentDir "script\build-installer.ts"
$shouldBuild = $BuildInstaller -or ($BuildDesktop -and -not $SkipDesktop) -or ((-not $SkipDesktop) -and (-not (Test-Path -LiteralPath $desktopExeCandidate -PathType Leaf)))
if ($shouldBuild) {
  if (-not (Test-Path -LiteralPath $installerBuilder -PathType Leaf)) {
    Write-Host "[ERRO] Script de build do instalador nao encontrado em: $installerBuilder" -ForegroundColor Red
    exit 1
  }
  Write-Host "[OnethyCode] Gerando build de producao ($Channel) para CLI + Desktop + Instalador .exe..." -ForegroundColor Cyan
  & $bunPath $installerBuilder "--channel=$Channel"
  if ($LASTEXITCODE -ne 0) {
    Write-Host "[ERRO] Falha ao compilar o build de producao ($Channel)." -ForegroundColor Red
    exit 1
  }
}

$desktopInstallRoot = Join-Path $env:LOCALAPPDATA "Programs\OnethyCode"
$desktopInstallApp = Join-Path $desktopInstallRoot "app"
$installedDesktopExe = $null

if (-not $SkipDesktop) {
  if (-not (Test-Path -LiteralPath $desktopExeCandidate -PathType Leaf)) {
    Write-Host "[ERRO] Executavel de producao nao encontrado em: $desktopExeCandidate" -ForegroundColor Red
    exit 1
  }

  $runningDesktop = Get-Process -Name "OnethyCode" -ErrorAction SilentlyContinue | Where-Object {
    try {
      $_.Path -and $_.Path.StartsWith($desktopInstallRoot, [System.StringComparison]::OrdinalIgnoreCase)
    } catch {
      $false
    }
  }
  if ($runningDesktop) {
    Write-Host "[ERRO] O OnethyCode Desktop instalado em $desktopInstallRoot esta em execucao. Feche o aplicativo e execute .\install.ps1 novamente." -ForegroundColor Red
    exit 1
  }

  if (Test-Path -LiteralPath $desktopInstallRoot) {
    Remove-Item -LiteralPath $desktopInstallRoot -Recurse -Force
  }
  New-Item -ItemType Directory -Path $desktopInstallRoot -Force | Out-Null
  Copy-Item -LiteralPath $desktopAppSource -Destination $desktopInstallApp -Recurse -Force

  $installedExe = Join-Path $desktopInstallApp "OnethyCode.exe"
  if (-not (Test-Path -LiteralPath $installedExe -PathType Leaf)) {
    Write-Host "[ERRO] Falha ao copiar OnethyCode.exe para $desktopInstallApp" -ForegroundColor Red
    exit 1
  }
  $installedDesktopExe = $installedExe
  Write-Host "[OK] Aplicacao desktop de producao instalada em: $desktopInstallApp" -ForegroundColor Green

  $stagedCliRoot = Join-Path $env:APPDATA "ai.opencode.desktop\cli"
  try {
    Get-CimInstance Win32_Process -Filter "Name = 'opencode-cli.exe'" -ErrorAction SilentlyContinue | Where-Object {
      $_.ExecutablePath -and $_.ExecutablePath.StartsWith($stagedCliRoot, [System.StringComparison]::OrdinalIgnoreCase)
    } | ForEach-Object {
      Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
    }
  } catch {}
  try {
    if (Test-Path -LiteralPath $stagedCliRoot -PathType Container) {
      Remove-Item -LiteralPath $stagedCliRoot -Recurse -Force -ErrorAction SilentlyContinue
    }
  } catch {}
  try {
    $obsoleteProdService = Join-Path $env:LOCALAPPDATA "omnicode\state\service-prod.json"
    if (Test-Path -LiteralPath $obsoleteProdService -PathType Leaf) {
      Remove-Item -LiteralPath $obsoleteProdService -Force -ErrorAction SilentlyContinue
    }
  } catch {}

  $copiedIcon = Join-Path $desktopInstallApp "icon.ico"
  $iconCandidates = @(
    (Join-Path $currentDir "packages\desktop\resources\icons\icon.ico"),
    (Join-Path $currentDir "packages\desktop\icons\$Channel\icon.ico"),
    (Join-Path $currentDir "packages\desktop\icons\prod\icon.ico")
  )
  $sourceIcon = $iconCandidates | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
  if ($sourceIcon) {
    Copy-Item -LiteralPath $sourceIcon -Destination $copiedIcon -Force
  }

  $wsh = New-Object -ComObject WScript.Shell
  $shortcutFolders = @(
    [Environment]::GetFolderPath("Desktop"),
    [Environment]::GetFolderPath("Programs")
  ) | Where-Object { -not [string]::IsNullOrWhiteSpace($_) -and (Test-Path -LiteralPath $_ -PathType Container) }
  foreach ($folder in $shortcutFolders) {
    $lnkPath = Join-Path $folder "OnethyCode.lnk"
    $shortcut = $wsh.CreateShortcut($lnkPath)
    $shortcut.TargetPath = $installedExe
    $shortcut.WorkingDirectory = $desktopInstallApp
    $shortcut.Description = "OnethyCode — Multi-Agent AI Coding Studio"
    if (Test-Path -LiteralPath $copiedIcon -PathType Leaf) {
      $shortcut.IconLocation = "$copiedIcon,0"
    } else {
      $shortcut.IconLocation = "$installedExe,0"
    }
    $shortcut.Save()
  }
  Write-Host "[OK] Atalhos do OnethyCode criados na Area de Trabalho e no Menu Iniciar!" -ForegroundColor Green
}
Write-Host "==========================================================" -ForegroundColor Cyan

# First-install personalization sync. Bun postinstall normally runs BEFORE the
# OnethyCode environment is set, so the bootstrap would otherwise be skipped.
# Never execute third-party scripts or enable MCP servers during this import.
# Explicit opt-out and CI guard keep offline/automated installs deterministic.
if ($env:ONETHY_SKIP_CUSTOMIZATION_SYNC -ne "1" -and $env:GITHUB_ACTIONS -ne "true" -and $env:CI -ne "true") {
  $bootstrap = Join-Path $currentDir "script\onethy-customizations-bootstrap.mjs"
  if (Test-Path -LiteralPath $bootstrap -PathType Leaf) {
    $previousRoot = $env:ONETHY_INSTALL_ROOT
    $previousOmni = $env:OMNICODE_ACTIVE
    $previousOnethy = $env:ONETHY_ACTIVE
    try {
      $env:ONETHY_INSTALL_ROOT = $currentDir
      $env:OMNICODE_ACTIVE = "1"
      $env:ONETHY_ACTIVE = "1"
      Push-Location -LiteralPath $currentDir
      try {
        & $nodePath $bootstrap
        if ($LASTEXITCODE -ne 0) {
          Write-Warning "OnethyCode personalizations were not synchronized. The CLI installation is still usable."
        }
      } finally {
        Pop-Location
      }
    } catch {
      Write-Warning "Unable to synchronize optional personalizations: $_"
    } finally {
      $env:ONETHY_INSTALL_ROOT = $previousRoot
      $env:OMNICODE_ACTIVE = $previousOmni
      $env:ONETHY_ACTIVE = $previousOnethy
    }
  }
}

if (-not $SkipCli -and $env:ONETHY_SKIP_PRECOMPILE -ne "1" -and $env:GITHUB_ACTIONS -ne "true" -and $env:CI -ne "true") {
  $precompileScript = Join-Path $currentDir "packages\cli\script\build-local-cache.ts"
  if (Test-Path -LiteralPath $precompileScript -PathType Leaf) {
    Write-Host "[OnethyCode] Pre-compilando bundle rapido do CLI + TUI..." -ForegroundColor Cyan
    try {
      & $bunPath $precompileScript
    } catch {
      Write-Warning "Unable to build optional local CLI cache: $_"
    }
  }
}

$standaloneInstaller = Join-Path $currentDir "dist\installer\OnethyCode-Setup.exe"
Write-Host ""
Write-Host "================ Resumo da Instalacao ($Channel) ================" -ForegroundColor Cyan
if (-not $SkipCli) {
  Write-Host "  Terminal CLI : onethy | onethy-code | omni | omnicode" -ForegroundColor Green
  Write-Host "  Abrir Producao : onethy desktop" -ForegroundColor Green
  Write-Host "  Abrir Dev      : onethy desktopdev" -ForegroundColor Green
}
if ($installedDesktopExe) {
  Write-Host "  App Desktop  : $installedDesktopExe" -ForegroundColor Green
}
if (Test-Path -LiteralPath $standaloneInstaller -PathType Leaf) {
  Write-Host "  Instalador   : $standaloneInstaller" -ForegroundColor Green
}
Write-Host "==================================================================" -ForegroundColor Cyan
