# Make Ruby start when you sign in to Windows (runs `npm run start` hidden, then opens it).
# Undo with scripts\uninstall-startup.ps1
$app = Split-Path -Parent $PSScriptRoot
Push-Location $app
Write-Host "Building Ruby (needed once, and again after code changes)..."
npm.cmd run build
if ($LASTEXITCODE -ne 0) { Pop-Location; throw "Build failed" }
Pop-Location
$startup = [Environment]::GetFolderPath("Startup")
$lnk = Join-Path $startup "Ruby.lnk"
$sh = New-Object -ComObject WScript.Shell
$s = $sh.CreateShortcut($lnk)
$s.TargetPath = "$env:WINDIR\System32\wscript.exe"
$s.Arguments = "`"$PSScriptRoot\ruby-start.vbs`""
$s.WorkingDirectory = $app
$s.Description = "Start Ruby"
$s.Save()
Write-Host "Done. Ruby will start when you sign in. Shortcut: $lnk"
