# evsiu Media on a Windows PC: one line, in PowerShell.
#
#   irm https://raw.githubusercontent.com/evsiu/evsiu-cinema/integration/deploy/home/install.ps1 | iex
#
# The server needs Linux, so this adds Windows' own Linux (WSL) with one small system called "evsiu", and runs the normal
# installer (install.sh) in it. Then it does what Windows needs on top: other devices at home can reach the app, and it starts
# again when you sign in to Windows. Paste the same line again any time: it keeps your keys and data, and it can move
# everything to another drive.
# Remove it: SELF-HOSTING.md, "On a Windows PC". Plain ASCII, and works in the PowerShell 5.1 every Windows has.

function Install-EvsiuMedia {
  $ErrorActionPreference = 'Stop'
  $name = 'evsiu'
  $base = if ($env:EVSIU_INSTALL_BASE) { $env:EVSIU_INSTALL_BASE } else { 'https://raw.githubusercontent.com/evsiu/evsiu-cinema/integration/deploy/home' }
  $moved = $false
  $yes = [bool]$env:EVSIU_YES          # take every suggested answer (used by the automatic test)
  $task_ = 'evsiu Media'
  $home_ = Join-Path $env:ProgramData 'evsiu'
  $env:WSL_UTF8 = '1'                  # wsl.exe writes UTF-16 otherwise

  function Say($t) { Write-Host ''; Write-Host $t -ForegroundColor White }
  function Ok($t) { Write-Host '  OK  ' -ForegroundColor Green -NoNewline; Write-Host $t }
  function Note($t) { Write-Host '  !   ' -ForegroundColor Yellow -NoNewline; Write-Host $t }
  # wsl.exe, quietly: its exit code in $script:wslExit, its words returned
  function Wsl-Quiet { $ErrorActionPreference = 'Continue'; $o = (& wsl.exe @args 2>&1 | Out-String); $script:wslExit = $LASTEXITCODE; $o }
  # wsl.exe, but not for ever: $false when it is still busy after that many seconds (a Linux that hangs never answers)
  function Wsl-Within($secs, $line) {
    $i = New-Object Diagnostics.ProcessStartInfo 'wsl.exe', $line
    $i.UseShellExecute = $false; $i.CreateNoWindow = $true
    $p = [Diagnostics.Process]::Start($i)
    if ($p.WaitForExit($secs * 1000)) { return $true }
    try { $p.Kill() } catch { }
    $false
  }

  # the drives it can live on: built-in or USB disks in Windows' own format (Linux's disk is one big file on it)
  function Get-Drives {
    foreach ($v in @(Get-Volume | Where-Object { $_.DriveLetter -and "$($_.DriveType)" -eq 'Fixed' -and "$($_.FileSystemType)" -in 'NTFS', 'ReFS' } | Sort-Object DriveLetter)) {
      $bus = try { "$((Get-Partition -DriveLetter $v.DriveLetter -ErrorAction Stop | Get-Disk -ErrorAction Stop).BusType)" } catch { '' }
      [pscustomobject]@{ Letter = "$($v.DriveLetter)".ToUpper(); Free = [math]::Floor($v.SizeRemaining / 1GB); Usb = $bus -eq 'USB' }
    }
  }
  # Windows' own drive when it has the room (it is usually the fast one), else the built-in drive with the most
  function Get-Suggested($drives) {
    $c = $drives | Where-Object { $_.Letter -eq $sys }
    if ($c -and $c.Free -ge 100) { return $sys }
    $d = @($drives | Where-Object { -not $_.Usb }) + @($c) | Where-Object { $_ } | Sort-Object Free -Descending | Select-Object -First 1
    if ($d) { $d.Letter } else { $drives[0].Letter }
  }
  function Read-Drive($drives, $default, $question) {
    if ($env:EVSIU_DRIVE) {
      $a = $env:EVSIU_DRIVE.Substring(0, 1).ToUpper()
      if (@($drives | ForEach-Object { $_.Letter }) -notcontains $a) { throw "It can't live on ${a}: (it needs a disk in this PC, formatted as NTFS, with enough free space)." }
      return $a
    }
    if ($yes -or @($drives).Count -lt 2) { return $default }
    Write-Host ''
    foreach ($d in $drives) { Write-Host "    $($d.Letter):  $($d.Free) GB free$(if ($d.Usb) { ' (USB: it has to stay plugged in)' })" }
    while ($true) {
      $a = ("$(Read-Host "  $question [$default]")".Trim() -replace '[:\\/]+$', '').ToUpper()
      if (-not $a) { return $default }
      if (@($drives | ForEach-Object { $_.Letter }) -contains $a) { return $a }
      Note "Type one of these letters: $(($drives | ForEach-Object { $_.Letter }) -join ', ')"
    }
  }
  # where its Linux is now ($null: not here yet)
  function Get-Place {
    $k = Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Lxss' -ErrorAction SilentlyContinue | ForEach-Object { Get-ItemProperty $_.PSPath } | Where-Object { $_.PSObject.Properties['DistributionName'] -and $_.DistributionName -eq $name } | Select-Object -First 1
    if (-not $k) { return $null }
    $dir = $k.BasePath -replace '^\\\\\?\\', ''
    $file = if ($k.PSObject.Properties['VhdFileName'] -and $k.VhdFileName) { $k.VhdFileName } else { 'ext4.vhdx' }
    $f = Get-Item -LiteralPath (Join-Path $dir $file) -ErrorAction SilentlyContinue
    [pscustomobject]@{ Letter = $dir.Substring(0, 1).ToUpper(); Size = $(if ($f) { [math]::Ceiling($f.Length / 1GB) } else { 0 }) }
  }
  # an empty folder for it on that drive, for you and administrators only (it holds your keys)
  function New-Place($letter) {
    foreach ($n in 'evsiu', 'evsiu-2', 'evsiu-3', 'evsiu-4') {
      $dir = "${letter}:\$n"
      if ((Test-Path -LiteralPath $dir) -and (Get-ChildItem -LiteralPath $dir -Force | Select-Object -First 1)) { continue }
      New-Item -ItemType Directory -Force $dir | Out-Null
      & icacls.exe $dir /inheritance:r /grant '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' "*$([Security.Principal.WindowsIdentity]::GetCurrent().User.Value):(OI)(CI)F" | Out-Null
      return $dir
    }
    throw "${letter}:\evsiu already has something in it. Move that away, then paste the line again."
  }
  function Move-Linux($letter, $place) {
    $to = New-Place $letter
    Say "Moving it from $($place.Letter): to ${letter}: ($($place.Size) GB)"
    Write-Host '  This can take a while. Keep this window open and the PC awake.'
    Stop-ScheduledTask -TaskName $task_ -ErrorAction SilentlyContinue   # it would start Linux again
    Start-Sleep 3
    # the server may be hanging, or its drive full: it gets a moment to stop by itself, then Linux is stopped from outside
    $null = Wsl-Within 150 "-d $name -u root --exec timeout 120 systemctl stop docker.socket docker"
    $null = Wsl-Within 30 "-d $name -u root --exec sync"
    if (-not (Wsl-Within 60 "--terminate $name") -and -not (Wsl-Within 90 '--shutdown')) {
      throw "Linux on this PC isn't answering, so it wasn't moved. Nothing was changed. Restart Windows, then paste the line again."
    }
    Start-Sleep 5
    $o = Wsl-Quiet --manage $name --move $to
    if ($script:wslExit -ne 0) {
      # its disk can stay held until all of WSL stops
      $null = Wsl-Quiet --shutdown
      Start-Sleep 10
      $o = Wsl-Quiet --manage $name --move $to
    }
    if ($script:wslExit -ne 0) {
      Start-ScheduledTask -TaskName $task_ -ErrorAction SilentlyContinue
      throw "Windows couldn't move it: $($o.Trim())`nIt is still on $($place.Letter): and nothing is lost. Run  wsl --update , restart Windows, then paste the line again."
    }
    Ok "It lives in $to now"
  }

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
  $sys = "$($env:SystemDrive[0])".ToUpper()
  $drives = @(Get-Drives)
  $place = Get-Place
  $free = ($drives | Measure-Object Free -Maximum).Maximum
  if (-not $place) {   # already here: the drive can be full, moving it is the way out
    if (-not $free -or $free -lt 25) { throw "Only $([int]$free) GB free on this PC's drives. It needs at least 25 GB (100 GB is comfortable). Free some space, then paste the line again." }
    $c = $drives | Where-Object { $_.Letter -eq $sys }
    if ($c -and $c.Free -lt 5) { throw "Only $($c.Free) GB free on ${sys}:. Windows itself needs about 5 GB there to add Linux, also when the rest goes on another drive. Free some space, then paste the line again." }
  }
  $ram = [math]::Round($pc.TotalPhysicalMemory / 1GB)
  if ($ram -lt 15) { Note "$ram GB of memory: Windows gives Linux half of it. 16 GB or more is comfortable." }
  Ok "$(($drives | ForEach-Object { "$($_.Letter): $($_.Free) GB free" }) -join ', '), $ram GB memory"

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
  if (-not (Wsl-Within 60 '--list --quiet')) { throw "Linux on this PC isn't answering. Nothing was changed. Restart Windows, then paste the line again." }
  $have = (Wsl-Quiet --list --quiet) -split "`r?`n" | ForEach-Object { $_.Trim() }
  if ($have -notcontains $name) {
    $fit = @($drives | Where-Object { $_.Free -ge 25 })
    $letter = Read-Drive $fit (Get-Suggested $fit) 'Which drive should everything go on?'
    $where = @()
    if ($letter -ne $sys) { $where = @('--location', (New-Place $letter)) }
    Write-Host "  Downloading a small Ubuntu for it, onto ${letter}:..."
    $o = Wsl-Quiet --install -d Ubuntu-24.04 --name $name --no-launch @where
    if ($script:wslExit -ne 0) { $null = Wsl-Quiet --update; $o = Wsl-Quiet --install -d Ubuntu-24.04 --name $name --no-launch @where }
    # the place it downloads from can be busy for a moment: that passes, and restarting Windows doesn't help it
    $net = 'HTTP_E_|WININET|WINHTTP|Failed to fetch'
    foreach ($wait in 20, 60, 120) {
      if ($script:wslExit -eq 0 -or $o -notmatch $net) { break }
      Note "Its download doesn't answer. Trying again in $wait seconds..."
      Start-Sleep $wait
      $o = Wsl-Quiet --install -d Ubuntu-24.04 --name $name --no-launch @where
    }
    if ($script:wslExit -ne 0) { throw "Couldn't add Linux: $($o.Trim())`n$(if ($o -match $net) { 'Check that this PC is online, then paste the line again in a few minutes.' } else { 'Restart Windows, then paste the line again.' })" }
  } elseif ($place) {
    # already here: it can move to another drive that has the room, with everything in it
    $fit = @($drives | Where-Object { $_.Letter -eq $place.Letter -or $_.Free -ge $place.Size + 10 })
    $letter = Read-Drive $fit $place.Letter "It is on $($place.Letter): and takes $($place.Size) GB. Enter keeps it there, another letter moves it"
    if ($letter -ne $place.Letter) { Move-Linux $letter $place; $moved = $true }
  }
  if (-not (Wsl-Within 300 "-d $name -u root --exec true")) { throw "Linux on this PC doesn't answer. Nothing is lost. Restart Windows, then paste the line again." }
  $o = Wsl-Quiet -d $name -u root --exec uname -r
  if ($script:wslExit -ne 0) { throw "Linux doesn't start on this PC: $($o.Trim())`nRestart Windows, then paste the line again." }
  $place = Get-Place
  # the installer reads this drive's free space (Linux itself only sees a disk that claims 1 TB)
  if ($place) { $null = Wsl-Quiet -d $name -u root --exec sh -c "echo $($place.Letter.ToLower()) > /etc/evsiu-drive" }
  Ok 'Linux is ready'

  # ---- keep it running, and reachable from the other devices at home
  # Windows stops an idle Linux and gives it a new inside address at every start: a small task, from sign-in on, holds it
  # open and points this PC's port 8095 at it.
  Say 'Letting your devices at home reach it'
  New-Item -ItemType Directory -Force $home_ | Out-Null
  @'
# evsiu Media: keeps its Linux running, points this PC's port at it, and gets it going again when it hangs (made by install.ps1;
# runs from sign-in on). What it did is in keep-running.log beside it.
$env:WSL_UTF8 = '1'
$name = 'evsiu'
$log = Join-Path $PSScriptRoot 'keep-running.log'
$script:port = '8095'
$script:mode = ''

function Log($t) {
  try {
    $old = @(Get-Content -LiteralPath $log -Tail 300 -ErrorAction SilentlyContinue)
    ($old + "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')  $t") | Set-Content -LiteralPath $log -Encoding ASCII
  } catch { }
}
function Start-Wsl($arguments) {
  $i = New-Object Diagnostics.ProcessStartInfo 'wsl.exe', $arguments
  $i.UseShellExecute = $false; $i.CreateNoWindow = $true; $i.RedirectStandardOutput = $true
  [Diagnostics.Process]::Start($i)
}
# what wsl.exe says, or $null when it doesn't finish in time (a hung Linux never answers)
function Ask($secs, $arguments) {
  $p = Start-Wsl $arguments
  $out = $p.StandardOutput.ReadToEndAsync()
  if (-not $p.WaitForExit($secs * 1000)) { try { $p.Kill() } catch { }; return $null }
  if ($out.Wait(2000)) { "$($out.Result)".Trim() } else { '' }
}
function Ask-Linux($secs, $command) { Ask $secs "-d $name -u root --exec sh -c `"$command`"" }

# Linux gets a new inside address at every start: pass this PC's port on to it
function Set-Port {
  $script:mode = Ask 60 "-d $name -u root --exec wslinfo --networking-mode"
  $p = Ask-Linux 30 'grep -s ^APP_PORT= /opt/evsiu/deploy/home/.env | cut -d= -f2'
  if ($p -match '^\d+$') { $script:port = $p }
  # "mirrored" Linux already shares this PC's address; the usual kind (NAT) needs the port passed on
  if ($script:mode -eq 'mirrored') { return }
  $ip = Ask-Linux 30 'ip -4 -o addr show eth0 | tr -s / \  | cut -d\  -f4'
  if ($ip -match '^\d+\.\d+\.\d+\.\d+$') { netsh interface portproxy set v4tov4 listenaddress=0.0.0.0 listenport=$script:port connectaddress=$ip connectport=$script:port | Out-Null }
}

# does the app answer, here and for the other devices? (127.0.0.1 can be Windows' own shortcut into Linux; 127.0.0.2 always takes
# the way the TVs take)
function Test-App {
  foreach ($a in $(if ($script:mode -eq 'mirrored') { '127.0.0.1' } else { '127.0.0.2', '127.0.0.1' })) {
    try {
      $r = [Net.WebRequest]::Create("http://${a}:$($script:port)/healthz")
      $r.Timeout = 10000; $r.ReadWriteTimeout = 10000; $r.Proxy = $null; $r.KeepAlive = $false
      $r.GetResponse().Close()
    } catch {
      $e = $_.Exception
      while ($e -and $e -isnot [Net.WebException]) { $e = $e.InnerException }
      if (-not $e -or -not $e.Response) { return $false }
      $code = [int]$e.Response.StatusCode; $e.Response.Close()
      if ($code -ge 500) { return $false }
    }
  }
  $true
}

# It has not answered for minutes: the app alone first, then its whole Linux. Never while it installs or updates, or when it was
# stopped on purpose. Returns whether something was restarted.
function Repair($again) {
  $s = Ask-Linux 60 "pgrep -f [e]vsiu-install.sh >/dev/null && echo busy; f=`$(sed -n s/^EVSIU_DATA=//p /opt/evsiu/deploy/home/.env | tr -d \'); test -e `$f/config/evsiu/updater/installing && echo busy; docker inspect -f {{.State.Status}} evsiu-cinema"
  if ($null -ne $s) {
    if ($s -match 'busy' -or $s -notmatch 'running') { return $false }
    if (-not $again) {
      Log 'the app does not answer: restarting it'
      if ($null -ne (Ask-Linux 120 'docker restart evsiu-cinema')) { return $true }
    }
  }
  Log "Linux $(if ($null -eq $s) { 'does not answer' } else { 'still gives no app' }): restarting it ($([math]::Round((Get-PSDrive $env:SystemDrive[0]).Free / 1GB)) GB free on $env:SystemDrive)"
  if ($null -eq (Ask 60 "--terminate $name")) { $null = Ask 60 '--shutdown' }
  $true
}

$repairs = 0
$fixing = $false
$next = Get-Date
while ($true) {
  Set-Port
  $hold = Start-Wsl "-d $name -u root --exec sleep infinity"   # ends only when Linux stops (an update of WSL, wsl --shutdown)
  $bad = 0
  while (-not $hold.WaitForExit($(if ($bad) { 30000 } else { 60000 }))) {
    if (Test-App) {
      if ($bad -ge 3 -or $fixing) { Log 'the app answers again' }
      $fixing = $false
      $bad = 0
      if ((Get-Date) -gt $next) { $repairs = 0 }
      continue
    }
    $bad++
    Set-Port
    if ($bad -lt 8 -or (Get-Date) -lt $next) { continue }
    if (Repair ($repairs -gt 0)) {
      # a repair that didn't help is tried again later and later: 10 minutes, 20, ... 2.5 hours
      $next = (Get-Date).AddMinutes(10 * [math]::Pow(2, [math]::Min($repairs, 4)))
      $repairs++
      $fixing = $true
    }
    $bad = 0
  }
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
    TaskName  = $task_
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
  if ($moved -and (Wsl-Quiet -d $name -u root --exec docker ps -aq --filter label=com.docker.compose.project=evsiu).Trim()) {
    Say "Moved. Everything is as it was: give it a few minutes to start, then open  http://localhost:$port"
    Write-Host '  To change your answers too, paste the line once more.'
    Write-Host ''
    return
  }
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
