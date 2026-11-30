# Ruby's hands on the PC, through Windows UI Automation (the accessibility API):
# it lists the buttons, boxes and links of a window by name, and clicks, types,
# presses keys or scrolls. The request arrives as JSON on stdin, so no text from
# the user or a web page is ever run as code. Output: JSON on stdout.
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms
Add-Type @'
using System; using System.Runtime.InteropServices;
public static class W {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, int x, int y, int d, UIntPtr e);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
}
'@
[W]::SetProcessDPIAware() | Out-Null
[Console]::InputEncoding = [Text.Encoding]::UTF8
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$q = [Console]::In.ReadToEnd() | ConvertFrom-Json
$AE = [System.Windows.Automation.AutomationElement]
$CT = [System.Windows.Automation.ControlType]

function Out($o) { $o | ConvertTo-Json -Depth 5 -Compress; exit 0 }

# The window to work in: the one named in the request, else the top window that is not Ruby herself.
function Target($name) {
  $wins = $AE::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
  foreach ($w in $wins) {
    $n = $w.Current.Name
    if (-not $n -or $n -match '^(Program Manager|Taskbar)$') { continue }
    if ($name) { if ($n -like "*$name*") { return $w } }
    elseif ($n -notmatch 'RUBY|Ruby \(phone|localhost:3443|localhost:3000') { return $w }
  }
  $null
}
function Focus($w) {
  $h = [IntPtr]$w.Current.NativeWindowHandle
  if ([W]::IsIconic($h)) { [W]::ShowWindow($h, 9) | Out-Null }
  [W]::SetForegroundWindow($h) | Out-Null
  Start-Sleep -Milliseconds 250
}

switch ($q.action) {
  'list' {
    $w = Target $q.window
    if (-not $w) { Out @{ error = 'no such window' } }
    Focus $w
    $types = @($CT::Button, $CT::Edit, $CT::Hyperlink, $CT::MenuItem, $CT::ListItem, $CT::TabItem, $CT::CheckBox, $CT::RadioButton, $CT::ComboBox, $CT::TreeItem, $CT::Document, $CT::SplitButton, $CT::Text)
    $conds = $types | ForEach-Object { New-Object System.Windows.Automation.PropertyCondition($AE::ControlTypeProperty, $_) }
    $found = $w.FindAll([System.Windows.Automation.TreeScope]::Descendants, (New-Object System.Windows.Automation.OrCondition($conds)))
    $items = @(); $i = 0
    foreach ($e in $found) {
      $c = $e.Current
      if ($c.IsOffscreen -or $c.BoundingRectangle.Width -lt 2 -or $c.BoundingRectangle.IsEmpty) { continue }
      $label = if ($c.Name) { $c.Name } elseif ($c.HelpText) { $c.HelpText } else { $c.AutomationId }
      if (-not $label -and $c.ControlType -ne $CT::Edit -and $c.ControlType -ne $CT::Document) { continue }
      if ($c.ControlType -eq $CT::Text -and $i -ge 70) { continue } # leave room for things to click
      $r = $c.BoundingRectangle
      $items += @{ id = ++$i; type = $c.ControlType.ProgrammaticName -replace 'ControlType\.', ''; name = ([string]$label).Substring(0, [Math]::Min(80, ([string]$label).Length)); x = [int]($r.X + $r.Width / 2); y = [int]($r.Y + $r.Height / 2); password = $c.IsPassword }
      if ($i -ge 110) { break }
    }
    Out @{ window = $w.Current.Name; handle = $w.Current.NativeWindowHandle; elements = $items }
  }
  'click' {
    $w = Target $q.window; if ($w) { Focus $w }
    [W]::SetCursorPos([int]$q.x, [int]$q.y) | Out-Null; Start-Sleep -Milliseconds 60
    $n = if ($q.double) { 2 } else { 1 }
    for ($k = 0; $k -lt $n; $k++) { [W]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero); [W]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 70 }
    Out @{ clicked = $true }
  }
  'type' {
    $w = Target $q.window; if ($w) { Focus $w }
    if ($q.x) { [W]::SetCursorPos([int]$q.x, [int]$q.y) | Out-Null; [W]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero); [W]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 150 }
    $f = $AE::FocusedElement
    if ($f -and $f.Current.IsPassword) { Out @{ error = 'that is a password box; Ruby never types passwords' } }
    # type through the clipboard: exact text, any language, no special-key surprises
    $old = [System.Windows.Forms.Clipboard]::GetText()
    [System.Windows.Forms.Clipboard]::SetText([string]$q.text)
    [System.Windows.Forms.SendKeys]::SendWait('^v'); Start-Sleep -Milliseconds 150
    if ($old) { [System.Windows.Forms.Clipboard]::SetText($old) } else { [System.Windows.Forms.Clipboard]::Clear() }
    Out @{ typed = ([string]$q.text).Length }
  }
  'keys' {
    $w = Target $q.window; if ($w) { Focus $w }
    [System.Windows.Forms.SendKeys]::SendWait([string]$q.send)
    Out @{ pressed = $q.send }
  }
  'scroll' {
    $w = Target $q.window; if ($w) { Focus $w }
    $d = if ($q.direction -eq 'up') { 120 } else { -120 }
    for ($k = 0; $k -lt [int]$q.amount; $k++) { [W]::mouse_event(0x800, 0, 0, $d, [UIntPtr]::Zero); Start-Sleep -Milliseconds 40 }
    Out @{ scrolled = $q.direction }
  }
}
Out @{ error = 'unknown action' }
