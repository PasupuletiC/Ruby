' Starts Ruby hidden in the background and opens it in the browser.
' Used by the Windows startup shortcut (scripts\install-startup.ps1).
Set sh = CreateObject("WScript.Shell")
Set fs = CreateObject("Scripting.FileSystemObject")
appDir = fs.GetParentFolderName(fs.GetParentFolderName(WScript.ScriptFullName))
sh.CurrentDirectory = appDir
sh.Run "cmd /c npm.cmd run start > data\server.log 2>&1", 0, False
WScript.Sleep 9000
sh.Run "http://localhost:3000", 1, False
