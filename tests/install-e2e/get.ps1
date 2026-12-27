# The text at an address, as `irm` gives it, for the Windows install check. GitHub's file server sometimes refuses a test computer for a while
# ("503 Backend.max_conn reached", 26 Dec 2026, twice in a row): that says nothing about the installer, so it is asked again for up to 5 minutes.
# Anything else (no such file, no network) fails at once.
param([Parameter(Mandatory)][string]$Url)
for ($i = 1; ; $i++) {
  try { return Invoke-RestMethod $Url } catch {
    if ([int]$_.Exception.Response.StatusCode -ne 503 -or $i -ge 20) { throw }
    Write-Host "GitHub is busy (503), asking again in 15 s ($i)"
    Start-Sleep 15
  }
}
