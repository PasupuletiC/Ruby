' Ruby as a desktop app: starts Ruby's server hidden (if it is not already
' running), waits for it, then opens Ruby in her own window - no browser tabs or
' address bar - on the right side of the screen.
' The window uses its own Edge profile (%LOCALAPPDATA%\RubyDesktop) so it can
' trust Ruby's local certificate and play her voice without a click; that
' profile only ever opens Ruby on this PC.
Set sh = CreateObject("WScript.Shell")
Set fs = CreateObject("Scripting.FileSystemObject")
appDir = fs.GetParentFolderName(fs.GetParentFolderName(WScript.ScriptFullName))
sh.CurrentDirectory = appDir
url = "https://localhost:3443"

Function Up()
  On Error Resume Next
  Set h = CreateObject("MSXML2.ServerXMLHTTP.6.0")
  h.setOption 2, 13056 ' accept Ruby's self-signed certificate
  h.open "GET", url & "/api/tasks", False
  h.setTimeouts 2000, 2000, 2000, 2000
  h.send
  Up = (Err.Number = 0 And h.status = 200)
End Function

If Not Up() Then
  sh.Run "cmd /c npm.cmd run phone >> data\server.log 2>&1", 0, False
  For i = 1 To 60
    WScript.Sleep 2000
    If Up() Then Exit For
  Next
End If

edge = sh.ExpandEnvironmentStrings("%ProgramFiles(x86)%") & "\Microsoft\Edge\Application\msedge.exe"
If Not fs.FileExists(edge) Then edge = sh.ExpandEnvironmentStrings("%ProgramFiles%") & "\Microsoft\Edge\Application\msedge.exe"
profile = sh.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\RubyDesktop"
sh.Run """" & edge & """ --app=" & url & " --user-data-dir=""" & profile & """ --ignore-certificate-errors --autoplay-policy=no-user-gesture-required --window-size=460,860 --no-first-run --no-default-browser-check", 1, False
