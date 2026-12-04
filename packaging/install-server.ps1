# WitBox server on Windows (experimental) — created by Avi Twil.  https://witbox.avitwil.io
#
# The WitBox server is a Linux program. On Windows it runs inside WSL2 (Windows Subsystem for Linux):
# this script installs WSL2 + Ubuntu 24.04 if needed, then runs the normal Linux installer inside it.
# The Windows app (WitBox.exe) is only a client; it connects to the server over your Tailscale network.
#
# Requirements: Windows 11 (or Windows 10 22H2), virtualization enabled in the BIOS, 16 GB RAM recommended.
# Run from the folder that also holds install.sh and witbox-linux-x86_64.tar.gz:
#     powershell -ExecutionPolicy Bypass -File install-server.ps1 [-Net builtin|system] [-Pc auto|vm|containers|none] ...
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
  [switch]$NoVoice, [switch]$Voice, [switch]$WithClaude, [switch]$Yes, [switch]$NoBrowser
)
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
function Say($t)  { Write-Host "==> $t" -ForegroundColor Cyan }
function Warn($t) { Write-Host "  ! $t" -ForegroundColor Yellow }
if ($Dir -notmatch '^/[A-Za-z0-9._/-]+$') { throw "-Dir must be a Linux path made of letters, digits, . _ - and / (got: $Dir)" }
if ($LinuxUser -notmatch '^[a-z_][a-z0-9_-]{0,30}$') { throw "-LinuxUser must be a plain Linux user name (got: $LinuxUser)" }
if ($Distro -notmatch '^[A-Za-z0-9._-]+$') { throw "-Distro must be a WSL distribution name (got: $Distro)" }

# --- administrator rights (needed once, to enable WSL and register the keep-alive task)
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) {
  Say 'Asking for administrator rights...'
  $pass = @('-NoExit', '-ExecutionPolicy', 'Bypass', '-File', "`"$($MyInvocation.MyCommand.Path)`"", '-Distro', $Distro, '-LinuxUser', $LinuxUser, '-Net', $Net, '-Pc', $Pc, '-Dir', $Dir)
  if ($Lang) { $pass += @('-Lang', $Lang) }
  if ($Name) { $pass += @('-Name', "`"$($Name -replace '"', '')`"") }
  if ($NoVoice) { $pass += '-NoVoice' }; if ($Voice) { $pass += '-Voice' }; if ($Yes) { $pass += '-Yes' }; if ($NoBrowser) { $pass += '-NoBrowser' }
  if ($WithClaude) { $pass += '-WithClaude' }
  Start-Process powershell -Verb RunAs -ArgumentList $pass
  exit
}
foreach ($f in 'install.sh', 'witbox-linux-x86_64.tar.gz') { if (-not (Test-Path (Join-Path $here $f))) { throw "$f must be in the same folder as this script ($here)." } }

# --- 1. WSL2
Say '1/5  WSL2'
$null = & wsl.exe --status 2>&1
if ($LASTEXITCODE -ne 0) {
  & wsl.exe --install --no-distribution
  Warn 'WSL was just enabled. RESTART Windows, then run this script again.'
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
# a dedicated Linux user with sudo, and systemd (WitBox runs as a service)
$setup = @"
set -e
id $LinuxUser >/dev/null 2>&1 || useradd -m -s /bin/bash -G sudo $LinuxUser
echo '$LinuxUser ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/90-$LinuxUser; chmod 440 /etc/sudoers.d/90-$LinuxUser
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
& wsl.exe -d $Distro -u $LinuxUser -- bash -lc "mkdir -p ~/witbox-setup && cp '$wslHere/install.sh' '$wslHere/witbox-linux-x86_64.tar.gz' ~/witbox-setup/ && sed -i 's/\r$//' ~/witbox-setup/install.sh && chmod +x ~/witbox-setup/install.sh && cd ~/witbox-setup && ./install.sh $flagLine"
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
Read-Host 'Press Enter to close'
