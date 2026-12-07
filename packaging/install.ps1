# WitBox for Windows, in one line — created by Avi Twil.  https://witbox.avitwil.io
#
#     irm https://witbox.avitwil.io/install.ps1 | iex
#
# Asks what to install — the WitBox app, the WitBox server, or both — downloads it from the latest GitHub release,
# checks the release's signature and every file against the release's signed SHA256SUMS, and runs it:
#   the app      WitBox-Setup.exe (per user, no administrator rights), silently, into the folder you choose
#   the server   a Linux program: it is installed inside WSL2 by install-server.ps1 (asks for administrator rights once)
# For scripts, set the answers before the line above (nothing is asked for what is set):
#     $env:WITBOX_MODE = 'app' | 'server' | 'both'
#     $env:WITBOX_DIR  = 'D:\Apps\WitBox'              the app's folder (default: %LOCALAPPDATA%\Programs\WitBox)
#     $env:WITBOX_NET  = 'builtin' | 'system'          server: how it joins your Tailscale network (default builtin)
#     $env:WITBOX_PC   = 'auto' | 'vm' | 'containers' | 'none'   server: the bots' computer (default auto)
#     $env:WITBOX_LANG = 'he' | 'en'                   server: interface language
#     $env:WITBOX_VERSION = '1.19.0'                   a specific release instead of the latest
# or save this file and run it with parameters:  .\install.ps1 -Mode both -Dir D:\Apps\WitBox -Net builtin -Pc auto
# The whole script is one function, so a download that is cut off in the middle runs nothing.
function Install-WitBox {
  param(
    [ValidateSet('', 'app', 'server', 'both')][string]$Mode = "$env:WITBOX_MODE",
    [string]$Dir = "$env:WITBOX_DIR",
    [ValidateSet('', 'builtin', 'system')][string]$Net = "$env:WITBOX_NET",
    [ValidateSet('', 'auto', 'vm', 'containers', 'none')][string]$Pc = "$env:WITBOX_PC",
    [ValidateSet('', 'he', 'en')][string]$Lang = "$env:WITBOX_LANG",
    [string]$Version = "$env:WITBOX_VERSION",
    [string]$Repo = $(if ($env:WITBOX_REPO) { $env:WITBOX_REPO } else { 'avitwil/WitBox' })
  )
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'   # Invoke-WebRequest is many times slower with its progress bar
  try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}
  function Say($t)  { Write-Host "==> $t" -ForegroundColor Cyan }
  function Warn($t) { Write-Host "  ! $t" -ForegroundColor Yellow }

  Write-Host ''
  Write-Host '  WitBox — your own team of AI bots.  by Avi Twil' -ForegroundColor White
  Write-Host ''
  if ($Repo -notmatch '^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$') { throw "WITBOX_REPO must look like owner/name (got: $Repo)" }
  if ($Version -and $Version -notmatch '^\d+\.\d+\.\d+$') { throw "WITBOX_VERSION must look like 1.19.0 (got: $Version)" }
  if (-not [Environment]::Is64BitOperatingSystem) { throw 'WitBox needs 64-bit Windows.' }

  if (-not $Mode) {
    Write-Host '  What would you like to install?'
    Write-Host '    1) the WitBox app      — a window on this PC that connects to a WitBox server'
    Write-Host '    2) the WitBox server   — the bots live here; runs inside WSL2 on this PC'
    Write-Host '    3) both'
    $a = Read-Host '  Choose 1, 2 or 3 [1]'
    $Mode = switch ($a.Trim()) { '2' { 'server' } '3' { 'both' } default { 'app' } }
  }
  $wantApp = $Mode -in 'app', 'both'; $wantServer = $Mode -in 'server', 'both'
  $defaultDir = Join-Path $env:LOCALAPPDATA 'Programs\WitBox'
  if ($wantApp -and -not $Dir) {
    if ($env:WITBOX_MODE) { $Dir = $defaultDir }
    else { $a = Read-Host "  Folder for the app [$defaultDir]"; $Dir = if ($a.Trim()) { $a.Trim().Trim('"') } else { $defaultDir } }
  }
  if ($wantApp) {
    if (-not [IO.Path]::IsPathRooted($Dir)) { throw "The app's folder must be a full path (got: $Dir)" }
    if ($Dir -match '["<>|?*]') { throw "The app's folder holds a character Windows does not allow in a path: $Dir" }
  }
  if ($wantServer) {
    if (-not $Net) { if ($env:WITBOX_MODE) { $Net = 'builtin' } else {
      Write-Host ''
      Write-Host '  How should the server reach your private Tailscale network?'
      Write-Host '    builtin — WitBox joins by itself, as its own device (recommended; nothing else to install)'
      Write-Host '    system  — through Tailscale installed inside WSL'
      $a = Read-Host '  Network: builtin or system [builtin]'; $Net = if ($a.Trim() -eq 'system') { 'system' } else { 'builtin' } } }
    if (-not $Pc) { if ($env:WITBOX_MODE) { $Pc = 'auto' } else {
      Write-Host ''
      Write-Host '  The bots get a computer of their own to browse and run programs on:'
      Write-Host '    auto       — the best this PC can run (recommended)'
      Write-Host '    vm         — one shared virtual machine (needs Windows 11 and nested virtualization)'
      Write-Host '    containers — a small container per bot'
      Write-Host '    none       — no computer: the bots chat, remember and use connectors only'
      $a = (Read-Host '  The bots'' computer [auto]').Trim(); $Pc = if ($a -in 'vm', 'containers', 'none') { $a } else { 'auto' } } }
  }

  $base = if ($Version) { "https://github.com/$Repo/releases/download/v$Version" } else { "https://github.com/$Repo/releases/latest/download" }
  $work = Join-Path ([IO.Path]::GetTempPath()) ('witbox-install-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
  New-Item -ItemType Directory -Path $work -Force | Out-Null
  Say "Downloading from $base"
  $sumsFile = Join-Path $work 'SHA256SUMS'
  Invoke-WebRequest -UseBasicParsing -Uri "$base/SHA256SUMS" -OutFile $sumsFile
  # The list of checksums has to be the publisher's. It is signed (ECDSA P-256; SHA256SUMS.sig is the signature, DER in
  # base64) with a key that is on neither GitHub nor the website: a release is WitBox's because of this key, not because
  # of where it was downloaded from. The same key is in server/release-key.mjs and install.sh. Releases before 1.26.8
  # carry no signature, and another repository's releases are not signed with this key: those go by the checksums.
  $releaseKey = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAECjeskvRVioVZSr6q2dX8PUsfHsLKy+6gNHY4uzDIi4NveUFfeN5rKC/uyIrB6u6vMrqpSRJdc79mVAbYsPJ8zg=='
  $signed = $Repo -eq 'avitwil/WitBox'
  if ($signed -and $Version) { try { if ([version]$Version -lt [version]'1.26.8') { $signed = $false } } catch {} }
  if ($signed) {
    $ec = $null
    try {   # the key, as this system's own verifier
      $spki = [Convert]::FromBase64String($releaseKey)
      $q = New-Object System.Security.Cryptography.ECPoint
      $q.X = [byte[]]$spki[($spki.Length - 64)..($spki.Length - 33)]
      $q.Y = [byte[]]$spki[($spki.Length - 32)..($spki.Length - 1)]
      $p = New-Object System.Security.Cryptography.ECParameters
      $p.Curve = [System.Security.Cryptography.ECCurve+NamedCurves]::nistP256
      $p.Q = $q
      $ec = [System.Security.Cryptography.ECDsa]::Create($p)
    } catch { $ec = $null }
    if (-not $ec) { Write-Host "  ! This system cannot check the release's signature (it needs .NET 4.7 or later); going by the checksums alone." -ForegroundColor Yellow }
    else {
      $sigFile = Join-Path $work 'SHA256SUMS.sig'
      try { Invoke-WebRequest -UseBasicParsing -Uri "$base/SHA256SUMS.sig" -OutFile $sigFile } catch { throw "This release is not signed (it has no SHA256SUMS.sig). Nothing was installed." }
      $ok = $false
      try {
        $der = [Convert]::FromBase64String(((Get-Content -LiteralPath $sigFile -Raw) -replace '\s', ''))
        # DER (SEQUENCE of two INTEGERs) to the two 32-byte numbers side by side, which is what .NET takes
        $i = 0
        if ($der[$i++] -ne 0x30) { throw 'not a signature' }
        if ($der[$i] -band 0x80) { $i += 1 + ($der[$i] -band 0x7f) } else { $i++ }
        $sig = New-Object byte[] 64
        foreach ($at in 0, 32) {
          if ($der[$i++] -ne 0x02) { throw 'not a signature' }
          $len = [int]$der[$i++]; $from = $i; $i += $len
          while ($len -gt 32 -and $der[$from] -eq 0) { $from++; $len-- }
          if ($len -lt 1 -or $len -gt 32 -or $i -gt $der.Length) { throw 'not a signature' }
          [Array]::Copy($der, $from, $sig, $at + 32 - $len, $len)
        }
        $ok = $ec.VerifyData([IO.File]::ReadAllBytes($sumsFile), $sig, [System.Security.Cryptography.HashAlgorithmName]::SHA256)
      } catch { $ok = $false }
      if (-not $ok) { throw "The release's SHA256SUMS is not signed with the WitBox release key (tampered with). Nothing was installed." }
    }
  }
  $sums = @{}
  foreach ($line in Get-Content -LiteralPath $sumsFile) { if ($line -match '^([0-9a-fA-F]{64})\s+\*?(.+)$') { $sums[$Matches[2].Trim()] = $Matches[1].ToLower() } }
  function Get-Verified([string]$name) {
    # downloads one release file and refuses it unless its SHA-256 is the one the release lists
    if (-not $sums.ContainsKey($name)) { throw "$name is not listed in the release's SHA256SUMS; refusing to run a file that cannot be verified." }
    $dest = Join-Path $work $name
    Write-Host "  $name"
    Invoke-WebRequest -UseBasicParsing -Uri "$base/$name" -OutFile $dest
    $got = (Get-FileHash -LiteralPath $dest -Algorithm SHA256).Hash.ToLower()
    if ($got -ne $sums[$name]) { Remove-Item -LiteralPath $dest -Force; throw "$name does not match the release's SHA256SUMS (corrupted or tampered with). Nothing was installed from it." }
    return $dest
  }

  if ($wantApp) {
    $setup = Get-Verified 'WitBox-Setup.exe'
    Say "Installing the WitBox app into $Dir"
    # NSIS: /S = silent; /D= must be the last argument and is taken as is, without quotes, spaces included
    $p = Start-Process -FilePath $setup -ArgumentList "/S /D=$Dir" -Wait -PassThru
    if ($p.ExitCode -ne 0) { throw "The app installer ended with code $($p.ExitCode)." }
    $exe = Join-Path $Dir 'WitBox.exe'
    if (Test-Path -LiteralPath $exe) { Write-Host "  The WitBox app is installed: $exe" -ForegroundColor Green } else { Warn "The installer finished, but $exe is not there." }
  }
  if ($wantServer) {
    $ps1 = Get-Verified 'install-server.ps1'
    $null = Get-Verified 'install.sh'
    $null = Get-Verified 'witbox-linux-x86_64.tar.gz'
    Say 'Installing the WitBox server inside WSL2 (a window asking for administrator rights opens once)'
    $args2 = @('-ExecutionPolicy', 'Bypass', '-File', "`"$ps1`"", '-Net', $Net, '-Pc', $Pc)
    if ($Lang) { $args2 += @('-Lang', $Lang) }
    $p = Start-Process -FilePath 'powershell.exe' -ArgumentList $args2 -Wait -PassThru
    if ($p.ExitCode -ne 0) { Warn "The server installer ended with code $($p.ExitCode). Run it again from: $ps1" }
    Write-Host "  The server's installer files stay in $work (needed if WSL asks for a restart and the install is run again)."
  } else {
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
  }
  Write-Host ''
  if ($wantApp -and -not $wantServer) { Write-Host 'Open WitBox from the Start menu and enter the address of your WitBox server.' -ForegroundColor Green }
  Write-Host 'Guide: https://witbox.avitwil.io'
}
# `irm … | iex` runs this with no arguments; saved to a file, the file's own parameters are passed on
Install-WitBox @args
