# Stop Ruby starting with Windows.
$lnk = Join-Path ([Environment]::GetFolderPath("Startup")) "Ruby.lnk"
if (Test-Path $lnk) { Remove-Item $lnk; Write-Host "Removed: $lnk" } else { Write-Host "Ruby was not set to start with Windows." }
