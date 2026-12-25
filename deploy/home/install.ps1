# evsiu Media on a Windows PC: one line, in PowerShell.
#
#   irm https://raw.githubusercontent.com/evsiu/evsiu-cinema/integration/deploy/home/install.ps1 | iex
#
# The server needs Linux, so this adds Windows' own Linux (WSL) with one small system called "evsiu", and runs the normal
# installer (install.sh) in it. Then it does what Windows needs on top: other devices at home can reach the app, and it starts
# again when you sign in to Windows. Paste the same line again any time: it keeps your keys and data.
# Remove it: SELF-HOSTING.md, "On a Windows PC". Plain ASCII, and works in the PowerShell 5.1 every Windows has.

function Install-EvsiuMedia {
  $ErrorActionPreference = 'Stop'
  $name = 'evsiu'
  $base = if ($env:EVSIU_INSTALL_BASE) { $env:EVSIU_INSTALL_BASE } else { 'https://raw.githubusercontent.com/evsiu/evsiu-cinema/integration/deploy/home' }
  $yes = [bool]$env:EVSIU_YES          # take every suggested answer (used by the automatic test)
  $home_ = Join-Path $env:ProgramData 'evsiu'
  $env:WSL_UTF8 = '1'                  # wsl.exe writes UTF-16 otherwise

  function Say($t) { Write-Host ''; Write-Host $t -ForegroundColor White }
  function Ok($t) { Write-Host '  OK  ' -ForegroundColor Green -NoNewline; Write-Host $t }
  function Note($t) { Write-Host '  !   ' -ForegroundColor Yellow -NoNewline; Write-Host $t }
  # wsl.exe, quietly: its exit code in $script:wslExit, its words returned
  function Wsl-Quiet { $ErrorActionPreference = 'Continue'; $o = (& wsl.exe @args 2>&1 | Out-String); $script:wslExit = $LASTEXITCODE; $o }

  # ---- administrator (the Linux part, the firewall and the start-up task need it)
  $me = New-Object Security.Principal.WindowsPrincipal ([Security.Principal.WindowsIdentity]::GetCurrent())
  if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Say 'Windows will ask for permission. The install goes on in the new window.'
    $line = "[Net.ServicePointManager]::SecurityProtocol = 'Tls12'; irm $base/install.ps1 | iex"
    try { Start-Process powershell.exe -Verb RunAs -ArgumentList '-NoExit', '-ExecutionPolicy', 'Bypass', '-Command', $line }
    catch { throw 'It needs that permission. Paste the line again and choose Yes.' }
    return
  }

  # ---- this computer
  Say 'Checking this PC'
  $os = [Environment]::OSVersion.Version
  if (-not [Environment]::Is64BitOperatingSystem -or $os.Build -lt 19041) { throw "This Windows is too old for it (Windows 10 version 2004 or newer, 64-bit). Run Windows Update, then paste the line again." }
  $pc = Get-CimInstance Win32_ComputerSystem
  $virt = (Get-CimInstance Win32_Processor | Select-Object -First 1).VirtualizationFirmwareEnabled
  if (-not $pc.HypervisorPresent -and -not $virt) {
    throw "Virtualization is switched off on this PC, and Linux needs it. Turn it on in the PC's BIOS/UEFI settings (often called Intel VT-x, AMD-V or SVM; https://aka.ms/enablevirtualization shows how), then paste the line again."
  }
  $free = [math]::Floor((Get-PSDrive ($env:SystemDrive[0])).Free / 1GB)
  if ($free -lt 25) { throw "Only $free GB free on $env:SystemDrive. It needs at least 25 GB (100 GB is comfortable). Free some space, then paste the line again." }
  $ram = [math]::Round($pc.TotalPhysicalMemory / 1GB)
  if ($ram -lt 15) { Note "$ram GB of memory: Windows gives Linux half of it. 16 GB or more is comfortable." }
  Ok "$free GB free, $ram GB memory"

  # ---- Windows' own Linux
  Say 'Getting Linux ready (WSL, a part of Windows)'
  $null = Wsl-Quiet --version
  if ($script:wslExit -ne 0) {
    Write-Host '  Installing it (a few minutes)...'
    $o = Wsl-Quiet --install --no-distribution
    if ($script:wslExit -ne 0) { $o = Wsl-Quiet --update; if ($script:wslExit -ne 0) { throw "Windows couldn't install WSL: $($o.Trim())`nRun Windows Update, restart, then paste the line again." } }
  }
  $vm = Get-WindowsOptionalFeature -Online -FeatureName VirtualMachinePlatform -ErrorAction SilentlyContinue
  if ($vm -and "$($vm.State)" -eq 'Disabled') { $vm = Enable-WindowsOptionalFeature -Online -FeatureName VirtualMachinePlatform -NoRestart -All; $vm = Get-WindowsOptionalFeature -Online -FeatureName VirtualMachinePlatform }
  $null = Wsl-Quiet --version
  if ($script:wslExit -ne 0 -or ($vm -and "$($vm.State)" -ne 'Enabled')) {
    Say 'Restart Windows now, then paste the same line again. It goes on from here.'
    return
  }
  $have = (Wsl-Quiet --list --quiet) -split "`r?`n" | ForEach-Object { $_.Trim() }
  if ($have -notcontains $name) {
    Write-Host '  Downloading a small Ubuntu for it...'
    $o = Wsl-Quiet --install -d Ubuntu-24.04 --name $name --no-launch
    if ($script:wslExit -ne 0) { $null = Wsl-Quiet --update; $o = Wsl-Quiet --install -d Ubuntu-24.04 --name $name --no-launch }
    if ($script:wslExit -ne 0) { throw "Couldn't add Linux: $($o.Trim())`nRestart Windows, then paste the line again." }
  }
  $o = Wsl-Quiet -d $name -u root --exec uname -r
  if ($script:wslExit -ne 0) { throw "Linux doesn't start on this PC: $($o.Trim())`nRestart Windows, then paste the line again." }
  Ok 'Linux is ready'

  # ---- keep it running, and reachable from the other devices at home
  # Windows stops an idle Linux and gives it a new inside address at every start: a small task, from sign-in on, holds it
  # open and points this PC's port 8095 at it.
  Say 'Letting your devices at home reach it'
  New-Item -ItemType Directory -Force $home_ | Out-Null
  @'
# evsiu Media: keeps its Linux running and points this PC's port at it (made by install.ps1; runs from sign-in on)
$env:WSL_UTF8 = '1'
$name = 'evsiu'
while ($true) {
  $mode = (& wsl.exe -d $name -u root --exec wslinfo --networking-mode 2>$null | Out-String).Trim()
  $port = (& wsl.exe -d $name -u root --exec sh -c 'grep -s ^APP_PORT= /opt/evsiu/deploy/home/.env | cut -d= -f2' 2>$null | Out-String).Trim()
  if ($port -notmatch '^\d+$') { $port = '8095' }
  # "mirrored" Linux already shares this PC's address; the usual kind (NAT) needs the port passed on
  if ($mode -ne 'mirrored') {
    $ip = (& wsl.exe -d $name -u root --exec sh -c 'ip -4 -o addr show eth0 | tr -s / \  | cut -d\  -f4' 2>$null | Out-String).Trim()
    if ($ip -match '^\d+\.\d+\.\d+\.\d+$') { netsh interface portproxy set v4tov4 listenaddress=0.0.0.0 listenport=$port connectaddress=$ip connectport=$port | Out-Null }
  }
  & wsl.exe -d $name -u root --exec sleep infinity   # returns only when Linux stops (an update of WSL, wsl --shutdown)
  Start-Sleep 5
}
'@ | Set-Content -Encoding ASCII (Join-Path $home_ 'keep-running.ps1')
  # only this PC's administrators may change what the task runs
  & icacls.exe $home_ /inheritance:r /grant '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' | Out-Null

  $port = 8095
  # the home network, and your own devices over Tailscale; never the internet
  Remove-NetFirewallRule -Name 'evsiu-media' -ErrorAction SilentlyContinue
  New-NetFirewallRule -Name 'evsiu-media' -DisplayName 'evsiu Media (home network)' -Direction Inbound -Action Allow -Protocol TCP -LocalPort $port -RemoteAddress LocalSubnet, '100.64.0.0/10' | Out-Null
  if ((Wsl-Quiet -d $name -u root --exec wslinfo --networking-mode).Trim() -eq 'mirrored' -and (Get-Command New-NetFirewallHyperVRule -ErrorAction SilentlyContinue)) {
    Remove-NetFirewallHyperVRule -Name 'evsiu-media' -ErrorAction SilentlyContinue
    New-NetFirewallHyperVRule -Name 'evsiu-media' -DisplayName 'evsiu Media (home network)' -Direction Inbound -VMCreatorId '{40E0AC32-46A5-438A-A0B2-2B479E8F2E90}' -Protocol TCP -LocalPorts $port -RemoteAddresses LocalSubnet | Out-Null
  }
  $user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
  $script_ = Join-Path $home_ 'keep-running.ps1'
  $task = @{
    TaskName  = 'evsiu Media'
    Action    = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$script_`""
    Trigger   = New-ScheduledTaskTrigger -AtLogOn -User $user
    Principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Highest
    Settings  = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 99 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew
  }
  Stop-ScheduledTask -TaskName $task.TaskName -ErrorAction SilentlyContinue
  Register-ScheduledTask @task -Force | Out-Null
  Start-ScheduledTask -TaskName $task.TaskName
  Ok 'Done, and it starts again whenever you sign in to Windows'

  if (-not $yes) {
    $a = Read-Host '  This PC has to stay awake to play films. Switch off sleep while it is plugged in? [Y/n]'
    if ($a -notmatch '^[nN]') { & powercfg.exe /change standby-timeout-ac 0; Ok 'Sleep is off while plugged in' }
  }

  # ---- the normal installer, inside it
  $route = Get-NetRoute -DestinationPrefix '0.0.0.0/0' -AddressFamily IPv4 -ErrorAction SilentlyContinue | Sort-Object { $_.RouteMetric + $_.InterfaceMetric } | Select-Object -First 1
  $lan = if ($route) { (Get-NetIPAddress -InterfaceIndex $route.InterfaceIndex -AddressFamily IPv4 | Select-Object -First 1).IPAddress } else { 'localhost' }
  $inside = @("EVSIU_WINDOWS=$($env:COMPUTERNAME.ToLower())", "EVSIU_HOST_IP=$lan")
  foreach ($k in 'EVSIU_REF', 'EVSIU_GITHUB_TOKEN') { $v = [Environment]::GetEnvironmentVariable($k); if ($v) { $inside += "$k=$v" } }
  # a private copy: the key goes along as a header (named here, filled in inside Linux, so it never shows in a command)
  $auth = if ($env:EVSIU_GITHUB_TOKEN) { "-H 'Authorization: token '`$EVSIU_GITHUB_TOKEN" } else { '' }
  $flag = if ($yes) { ' --yes' } else { '' }
  $ErrorActionPreference = 'Continue'
  & wsl.exe -d $name -u root --cd / --exec env @inside bash -c "curl -fsSL --retry 3 $auth $base/install.sh -o /root/evsiu-install.sh && bash /root/evsiu-install.sh$flag"
  if ($LASTEXITCODE -ne 0) { throw 'The install stopped (the lines above say why). Paste the same line again to go on: it keeps your answers.' }
  Say "On this PC, open  http://localhost:$port   On your other devices at home:  http://${lan}:$port"
  Write-Host "  Commands in the guide that start with 'sudo' go in its Linux: open it with   wsl -d $name -u root"
  Write-Host ''
}

try { Install-EvsiuMedia; $global:LASTEXITCODE = 0 }
catch { Write-Host ''; Write-Host $_.Exception.Message -ForegroundColor Red; Write-Host ''; $global:LASTEXITCODE = 1 }
