# Install Ruby as a desktop app: a "Ruby" icon on the Desktop and in the Start
# menu, and (unless -NoStartup) Ruby starting by herself when you sign in.
# Undo with scripts\uninstall-startup.ps1 and by deleting the Desktop icon.
param([switch]$NoStartup)
$app = Split-Path -Parent $PSScriptRoot
Add-Type -AssemblyName System.Drawing

Push-Location $app
Write-Host "Building Ruby (needed once, and again after code changes)..."
npm.cmd run build
if ($LASTEXITCODE -ne 0) { Pop-Location; throw "Build failed" }
Pop-Location

# Trust Ruby's own certificate authority on this PC (for you only), so her window
# may use the microphone. Windows shows a security prompt: choose Yes. Made by
# the phone server on its first start, so start Ruby once before installing.
$caCrt = Join-Path $app "data\ruby-ca.crt"
if (Test-Path $caCrt) {
  Import-Certificate -FilePath $caCrt -CertStoreLocation Cert:\CurrentUser\Root | Out-Null
  Write-Host "Ruby's certificate is trusted on this PC."
} else {
  Write-Host "Start Ruby once (npm.cmd run phone), then run this installer again to trust her certificate."
}

# Ruby's icon as a .ico (made from public\icon-512.png)
$ico = Join-Path $app "public\ruby.ico"
$png = [Drawing.Bitmap]::new((Join-Path $app "public\icon-512.png"))
$small = [Drawing.Bitmap]::new($png, 256, 256)
$fsIco = [IO.File]::Create($ico)
[Drawing.Icon]::FromHandle($small.GetHicon()).Save($fsIco)
$fsIco.Close(); $small.Dispose(); $png.Dispose()

$sh = New-Object -ComObject WScript.Shell
function Shortcut($folder) {
  $s = $sh.CreateShortcut((Join-Path $folder "Ruby.lnk"))
  $s.TargetPath = "$env:WINDIR\System32\wscript.exe"
  $s.Arguments = "`"$PSScriptRoot\ruby-desktop.vbs`""
  $s.WorkingDirectory = $app
  $s.IconLocation = $ico
  $s.Description = "Ruby, your assistant"
  $s.Save()
}
Shortcut ([Environment]::GetFolderPath("Desktop"))
Shortcut ([Environment]::GetFolderPath("Programs"))
if (-not $NoStartup) { Shortcut ([Environment]::GetFolderPath("Startup")) }
Write-Host "Done. Double-click Ruby on your Desktop." $(if (-not $NoStartup) { "She will also start when you sign in." })
