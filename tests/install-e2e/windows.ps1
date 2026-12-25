# From Windows: does the app answer on this PC's own address (localhost) and on the one the TVs use?
$bad = 0
$route = Get-NetRoute -DestinationPrefix '0.0.0.0/0' -AddressFamily IPv4 | Sort-Object { $_.RouteMetric + $_.InterfaceMetric } | Select-Object -First 1
$lan = (Get-NetIPAddress -InterfaceIndex $route.InterfaceIndex -AddressFamily IPv4 | Select-Object -First 1).IPAddress
foreach ($a in 'localhost', $lan) {
  try { $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 20 "http://${a}:8095/healthz"; "  ok  the app answers at http://${a}:8095 ($($r.StatusCode))" }
  catch { "  NO  http://${a}:8095: $($_.Exception.Message)"; $bad = 1 }
}
$r = Get-NetFirewallRule -Name 'evsiu-media' -ErrorAction SilentlyContinue
if ($r.Enabled -eq 'True') { '  ok  the firewall lets the home network in' } else { '  NO  no firewall rule'; $bad = 1 }
$global:LASTEXITCODE = $bad
