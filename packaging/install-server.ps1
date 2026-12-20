# WitBox server on Windows (experimental) — created by Avi Twil.  https://witbox.avitwil.io
#
# The WitBox server is a Linux program. On Windows it runs inside WSL2 (Windows Subsystem for Linux):
# this script installs WSL2 + Ubuntu 24.04 if needed, then runs the normal Linux installer inside it.
# The Windows app (WitBox.exe) is only a client; it connects to the server over your Tailscale network.
#
# Requirements: Windows 11 (or Windows 10 22H2), virtualization enabled in the BIOS, 16 GB RAM recommended.
# Run from the folder that also holds install.sh, witbox-linux-x86_64.tar.gz, SHA256SUMS and SHA256SUMS.sig (what
# install.ps1 downloads; the same files are in every release):
#     powershell -ExecutionPolicy Bypass -File install-server.ps1 [-Net builtin|system] [-Pc auto|vm|containers|none] ...
# The files are copied into a folder only administrators can write to, and checked THERE (the signature of SHA256SUMS,
# then install.sh and the tarball against it) before anything from them runs: a program of yours cannot swap them
# between the check and the use. The Linux user the server runs as gets no sudo rights of its own: the one step that
# needs root is run for it from here (install.sh --root-steps), and the installer's own narrow sudoers rule
# (start/stop/restart of the two WitBox services, nothing else) is what stays.
#   -Unsigned    the files are not from the WitBox release key (another repository, or a release before 1.26.8): checksums only
#   -Unverified  files you built yourself: nothing is checked (SHA256SUMS is not needed)
#   -From <dir>  the folder that holds the files (default: this script's folder)
#   -AllowDowngrade  install a release older than the one installed (refused otherwise)
# The same choices as the Linux installer (install.sh --help):
#   -Net        builtin (default): WitBox joins your Tailscale network by itself; system: Tailscale is installed inside WSL
#   -Pc         the bots' computer: auto (default; a virtual machine where WSL has /dev/kvm, else containers), vm, containers, none
#   -Dir        the server's folder inside WSL (default /opt/witbox)
#   -Lang he|en, -Name <your first name>, -NoVoice
#   -WithClaude offer the Claude sign-in inside the Linux installer (default: no; every provider is connected in the setup wizard)
#   -Yes        ask nothing inside the Linux installer (recommended defaults; no waiting for sign-ins)
#   -NoBrowser  do not open the setup wizard in the browser at the end
param(
  [string]$Distro = 'Ubuntu-24.04', [string]$LinuxUser = 'witbox',
  [ValidateSet('builtin', 'system')][string]$Net = 'builtin',
  [ValidateSet('auto', 'vm', 'containers', 'none')][string]$Pc = 'auto',
  [string]$Dir = '/opt/witbox', [ValidateSet('', 'he', 'en')][string]$Lang = '', [string]$Name = '',
  [switch]$NoVoice, [switch]$Voice, [switch]$WithClaude, [switch]$Yes, [switch]$NoBrowser,
  [string]$From = '', [switch]$Unsigned, [switch]$Unverified, [switch]$AllowDowngrade
)
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $From) { $From = $here }
function Say($t)  { Write-Host "==> $t" -ForegroundColor Cyan }
function Warn($t) { Write-Host "  ! $t" -ForegroundColor Yellow }
if ($Dir -notmatch '^/[A-Za-z0-9._/-]+$') { throw "-Dir must be a Linux path made of letters, digits, . _ - and / (got: $Dir)" }
if ($LinuxUser -notmatch '^[a-z_][a-z0-9_-]{0,30}$') { throw "-LinuxUser must be a plain Linux user name (got: $LinuxUser)" }
if ($Distro -notmatch '^[A-Za-z0-9._-]+$') { throw "-Distro must be a WSL distribution name (got: $Distro)" }

# --- administrator rights (needed once, to enable WSL and register the keep-alive task)
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) {
  Say 'Asking for administrator rights...'
  # The elevated process must not run a file that a program of yours can still change: it is started with a short
  # command (its text is fixed by this command line) that copies this script into a folder only administrators can write
  # to, compares it with the hash taken now, and only then runs it. install.ps1 does the same with the hash from the
  # signed SHA256SUMS; run on its own, this is the best that can be done.
  $pass = @('-Distro', $Distro, '-LinuxUser', $LinuxUser, '-Net', $Net, '-Pc', $Pc, '-Dir', $Dir)
  if ($Lang) { $pass += @('-Lang', $Lang) }
  if ($Name) { $pass += @('-Name', ($Name -replace '"', '')) }
  if ($NoVoice) { $pass += '-NoVoice' }; if ($Voice) { $pass += '-Voice' }; if ($Yes) { $pass += '-Yes' }; if ($NoBrowser) { $pass += '-NoBrowser' }
  if ($WithClaude) { $pass += '-WithClaude' }; if ($Unsigned) { $pass += '-Unsigned' }; if ($Unverified) { $pass += '-Unverified' }; if ($AllowDowngrade) { $pass += '-AllowDowngrade' }
  $stub = @'
$ErrorActionPreference = 'Stop'
$src = '__SRC__'; $want = '__HASH__'; $pass = __PASS__
$dst = Join-Path (Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'WitBox') ('Setup-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $dst -Force | Out-Null
try {
  $f = Join-Path $dst 'install-server.ps1'
  Copy-Item -LiteralPath (Join-Path $src 'install-server.ps1') -Destination $f
  if ((Get-FileHash -LiteralPath $f -Algorithm SHA256).Hash.ToLower() -ne $want) { throw 'install-server.ps1 is not the file that was checked (it changed): nothing was run.' }
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $f @pass -From $src
} finally { Remove-Item -LiteralPath $dst -Recurse -Force -ErrorAction SilentlyContinue }
'@
  $q = { param($x) "'" + ($x -replace "'", "''") + "'" }
  $stub = $stub.Replace('__SRC__', ($From -replace "'", "''")).Replace('__HASH__', (Get-FileHash -LiteralPath $MyInvocation.MyCommand.Path -Algorithm SHA256).Hash.ToLower()).Replace('__PASS__', '@(' + (($pass | ForEach-Object { & $q $_ }) -join ',') + ')')
  Start-Process powershell -Verb RunAs -ArgumentList @('-NoExit', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($stub)))
  exit
}
$stage = ''
trap { if ($stage) { Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue }; break }
foreach ($f in 'install.sh', 'witbox-linux-x86_64.tar.gz') { if (-not (Test-Path (Join-Path $From $f))) { throw "$f must be in the same folder as this script ($From)." } }

# --- 0. the files: copied into a folder only administrators can write to (Program Files), and checked THERE, so that
# what was checked is what is used. SHA256SUMS has to be the publisher's (signed with the release key; the same key as
# in install.ps1, install.sh and server/release-key.mjs), and install.sh and the tarball have to be listed in it.
Say '0/5  Checking the files'
$stage = Join-Path (Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'WitBox') ('Setup-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $stage -Force | Out-Null
foreach ($f in 'install.sh', 'witbox-linux-x86_64.tar.gz') { Copy-Item -LiteralPath (Join-Path $From $f) -Destination (Join-Path $stage $f) }
if ($Unverified) { Warn 'The files are used as they are (-Unverified): nothing was checked.' }
else {
  foreach ($f in 'SHA256SUMS', 'SHA256SUMS.sig') {
    if ($f -eq 'SHA256SUMS.sig' -and $Unsigned) { continue }
    if (-not (Test-Path -LiteralPath (Join-Path $From $f))) { throw "$f must be in the same folder as this script ($From): it is what the other files are checked against. (Files you built yourself: -Unverified. A release of another repository, or from before 1.26.8: -Unsigned.)" }
    Copy-Item -LiteralPath (Join-Path $From $f) -Destination (Join-Path $stage $f)
  }
  if (-not $Unsigned) {
    $releaseKey = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAECjeskvRVioVZSr6q2dX8PUsfHsLKy+6gNHY4uzDIi4NveUFfeN5rKC/uyIrB6u6vMrqpSRJdc79mVAbYsPJ8zg=='
    $ok = $false
    try {
      $spki = [Convert]::FromBase64String($releaseKey)
      $q = New-Object System.Security.Cryptography.ECPoint
      $q.X = [byte[]]$spki[($spki.Length - 64)..($spki.Length - 33)]
      $q.Y = [byte[]]$spki[($spki.Length - 32)..($spki.Length - 1)]
      $ecp = New-Object System.Security.Cryptography.ECParameters
      $ecp.Curve = [System.Security.Cryptography.ECCurve+NamedCurves]::nistP256
      $ecp.Q = $q
      $ec = [System.Security.Cryptography.ECDsa]::Create($ecp)
      # DER (SEQUENCE of two INTEGERs) to the two 32-byte numbers side by side, which is what .NET takes
      $der = [Convert]::FromBase64String(((Get-Content -LiteralPath (Join-Path $stage 'SHA256SUMS.sig') -Raw) -replace '\s', ''))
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
      $ok = $ec.VerifyData([IO.File]::ReadAllBytes((Join-Path $stage 'SHA256SUMS')), $sig, [System.Security.Cryptography.HashAlgorithmName]::SHA256)
    } catch { $ok = $false }
    if (-not $ok) { throw "SHA256SUMS is not signed with the WitBox release key (or this system cannot check it: it needs .NET 4.7 or later). Nothing was installed. (-Unsigned goes by the checksums alone.)" }
    Write-Host '  the list of checksums is signed with the WitBox release key' -ForegroundColor Green
  } else { Warn 'No signature check (-Unsigned): going by the checksums alone.' }
  $sums = @{}
  foreach ($line in Get-Content -LiteralPath (Join-Path $stage 'SHA256SUMS')) { if ($line -match '^([0-9a-fA-F]{64})\s+\*?(.+)$') { $sums[$Matches[2].Trim()] = $Matches[1].ToLower() } }
  foreach ($f in 'install.sh', 'witbox-linux-x86_64.tar.gz') {
    if (-not $sums.ContainsKey($f)) { throw "$f is not listed in SHA256SUMS; refusing to run a file that cannot be verified." }
    if ((Get-FileHash -LiteralPath (Join-Path $stage $f) -Algorithm SHA256).Hash.ToLower() -ne $sums[$f]) { throw "$f does not match SHA256SUMS (corrupted or tampered with). Nothing was installed." }
    Write-Host "  $f matches the list"
  }
}
$here = $stage   # from here on the checked copies are the ones used

# --- 1. WSL2
Say '1/5  WSL2'
$null = & wsl.exe --status 2>&1
if ($LASTEXITCODE -ne 0) {
  & wsl.exe --install --no-distribution
  Warn 'WSL was just enabled. RESTART Windows, then run this script again.'
  Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
  Read-Host 'Press Enter to close'; exit
}
& wsl.exe --update | Out-Null
& wsl.exe --set-default-version 2 | Out-Null

# --- 2. Ubuntu
Say "2/5  $Distro"
$env:WSL_UTF8 = '1'
$have = (& wsl.exe -l -q) -replace "`0", '' | Where-Object { $_.Trim() -eq $Distro }
if (-not $have) {
  & wsl.exe --install -d $Distro --no-launch
  if ($LASTEXITCODE -ne 0) { throw "Could not install $Distro. Install it from the Microsoft Store and run this script again." }
}
# a dedicated Linux user, and systemd (WitBox runs as a service). The user has NO sudo rights of its own: the server (and
# anything that breaks out of a bot's sandbox) runs as this user, so it must not be root. The one step that needs root
# is run for it in step 4, and it leaves the Linux installer's narrow rule (start/stop/restart of the WitBox services).
# The blanket rule that earlier versions of this script wrote is removed.
$setup = @"
set -e
id $LinuxUser >/dev/null 2>&1 || useradd -m -s /bin/bash $LinuxUser
rm -f /etc/sudoers.d/90-$LinuxUser
printf '[boot]\nsystemd=true\n[user]\ndefault=$LinuxUser\n[network]\nhostname=witbox\ngenerateHosts=true\n' > /etc/wsl.conf
"@
$setup -replace "`r", '' | & wsl.exe -d $Distro -u root -- bash -s
if ($LASTEXITCODE -ne 0) { throw 'Could not prepare the Linux user inside WSL.' }
& wsl.exe --terminate $Distro | Out-Null
Start-Sleep -Seconds 3

# --- 3. the bots' computer: a virtual machine needs nested virtualization (on by default in Windows 11); containers do not
Say '3/5  The bots'' computer'
$kvm = (& wsl.exe -d $Distro -u root -- bash -c 'test -e /dev/kvm && echo yes || echo no').Trim()
if ($Pc -eq 'vm' -and $kvm -ne 'yes') { Warn 'No /dev/kvm inside WSL (needs Windows 11 and a CPU with nested virtualization): the virtual machine cannot be built. Using containers instead.'; $Pc = 'containers' }
if ($Pc -eq 'auto') { Write-Host "  /dev/kvm inside WSL: $kvm — the Linux installer picks the best that can run here." }

# --- 4. the Linux installer
Say '4/5  Installing WitBox inside WSL (the sign-in link for your Tailscale network will appear below)'
$wslHere = (& wsl.exe -d $Distro -u $LinuxUser -- wslpath -a "$here").Trim()
$flags = @('--server-only', '--dir', $Dir, '--net', $Net)
if ($Pc -ne 'auto') { $flags += @('--pc', $Pc) }
if ($Lang) { $flags += @('--lang', $Lang) }
if ($Name) { $flags += @('--name', "'" + ($Name -replace "[^\p{L}\p{N} ._-]", '') + "'") }   # only letters, digits, space . _ - reach the shell
if ($NoVoice) { $flags += '--no-voice' }; if ($Voice) { $flags += '--voice' }
if (-not $WithClaude) { $flags += '--skip-claude' }; if ($Yes) { $flags += '--yes' }
$flagLine = $flags -join ' '
$setupCmd = "mkdir -p ~/witbox-setup && cp '$wslHere/install.sh' '$wslHere/witbox-linux-x86_64.tar.gz' ~/witbox-setup/ && sed -i 's/\r$//' ~/witbox-setup/install.sh && chmod +x ~/witbox-setup/install.sh && cd ~/witbox-setup"
if ($AllowDowngrade) { $flagLine += ' --allow-downgrade' }
# 4a. what the root step needs to know (the installer works it out: the bots' computer, the service): asked of the installer
# itself, as the plain user. Only plain words come back through here: every value is checked before root sees it.
$out = & wsl.exe -d $Distro -u $LinuxUser -- bash -lc "$setupCmd && ./install.sh --print-root-args --yes $flagLine" | Out-String
$ra = @{}
foreach ($l in ($out -split "`n")) { if ($l -match '^ROOT-ARGS: (.+)$') { foreach ($t in ($Matches[1].Trim() -split ' ')) { if ($t -match '^(user|dir|net|pc|service|stt)=([A-Za-z0-9._/-]*)$') { $ra[$Matches[1]] = $Matches[2] } } } }
if ($ra['user'] -ne $LinuxUser -or $ra['dir'] -ne $Dir -or $ra['net'] -notin 'builtin', 'system' -or $ra['pc'] -notin 'vm', 'containers', 'none' -or $ra['service'] -notin 'systemd', 'process', 'none' -or $ra['stt'] -notin '0', '1') {
  throw 'The Linux installer did not say what the root step needs (see above). Nothing was installed.'
}
# 4b. the root step, run as root from the checked copy of install.sh (never from the user's home, which the user can write to)
Say 'Administrator step inside WSL (system packages, the service, one narrow sudo rule)'
$rootLine = "user=$($ra['user']) dir=$($ra['dir']) net=$($ra['net']) pc=$($ra['pc']) service=$($ra['service']) stt=$($ra['stt'])"
& wsl.exe -d $Distro -u root -- bash -c "bash '$wslHere/install.sh' --root-steps $rootLine"
if ($LASTEXITCODE -ne 0) { throw 'The administrator step inside WSL failed (see above). Nothing was installed.' }
# 4c. everything else as the user, who needs no password for any of it
if ($Pc -eq 'auto') { $flagLine += " --pc $($ra['pc'])" }   # the same choice the root step was made for
& wsl.exe -d $Distro -u $LinuxUser -- bash -lc "$setupCmd && ./install.sh --root-done $flagLine"
if ($LASTEXITCODE -ne 0) { Warn 'The Linux installer reported a problem (see above). You can run it again any time with this script.' }

# --- 5. keep WSL (and so WitBox) running whenever you are signed in to Windows
Say '5/5  Start WitBox with Windows'
$action  = New-ScheduledTaskAction -Execute 'wsl.exe' -Argument "-d $Distro --exec sleep infinity"
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$set     = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -Hidden
Register-ScheduledTask -TaskName 'WitBox server (WSL)' -Action $action -Trigger $trigger -Settings $set -Force | Out-Null
Start-ScheduledTask -TaskName 'WitBox server (WSL)'

$url = ((& wsl.exe -d $Distro -u $LinuxUser -- bash -lc 'witbox url 2>/dev/null') | Out-String).Trim()
# a new install: the setup wizard listens on 127.0.0.1 inside WSL, which Windows reaches as localhost
$setupUrl = ''
$lines = & wsl.exe -d $Distro -u $LinuxUser -- bash -lc 'witbox setup url 2>/dev/null'
foreach ($l in @($lines)) { if ("$l" -match '(http://127\.0\.0\.1:\d+/setup\?t=[0-9a-f]+)') { $setupUrl = $Matches[1] } }
Write-Host ''
Write-Host 'WitBox is installed.' -ForegroundColor Green
if ($url -match '^https?://') { Write-Host "Open the WitBox app and enter this address:  $url" } else { Write-Host "The address appears once the server is signed in to your Tailscale network:  wsl -d $Distro -- witbox url" }
if ($setupUrl) {
  Write-Host 'Finish the setup (model providers, the network, the apps) in your browser:' -ForegroundColor Green
  Write-Host "  $setupUrl"
  Write-Host "  (or in a terminal:  wsl -d $Distro -- witbox setup)"
  if (-not $NoBrowser) { Start-Process $setupUrl }
}
Write-Host 'This PC reaches WitBox over the same Tailscale network: install Tailscale for Windows and sign in to the same account.'
Write-Host "Manage the server:  wsl -d $Distro -- witbox status"
Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
Read-Host 'Press Enter to close'
