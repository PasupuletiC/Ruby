# Ruby's desktop pop-up: a small robot card that slides up in the bottom-right
# corner, above every window, then fades away. Click it to open the email.
# The text arrives as JSON on stdin ({ title, from, subject, preview, url }),
# so nothing from an email is ever run as code.
param([string]$robot)
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[Console]::InputEncoding = [Text.Encoding]::UTF8
$d = [Console]::In.ReadToEnd() | ConvertFrom-Json

$W = 400; $H = 128
$area = [Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$f = New-Object Windows.Forms.Form
$f.FormBorderStyle = 'None'; $f.ShowInTaskbar = $false; $f.TopMost = $true
$f.StartPosition = 'Manual'; $f.Size = New-Object Drawing.Size $W, $H
$f.BackColor = [Drawing.Color]::FromArgb(4, 16, 31); $f.Opacity = 0
$x = $area.Right - $W - 16; $yEnd = $area.Bottom - $H - 16; $y = $area.Bottom
$f.Location = New-Object Drawing.Point $x, $y
$f.Cursor = 'Hand'

# rounded corners and a glowing blue border
$f.Add_Load({
  $p = New-Object Drawing.Drawing2D.GraphicsPath; $r = 28
  $p.AddArc(0, 0, $r, $r, 180, 90); $p.AddArc($W - $r, 0, $r, $r, 270, 90)
  $p.AddArc($W - $r, $H - $r, $r, $r, 0, 90); $p.AddArc(0, $H - $r, $r, $r, 90, 90); $p.CloseFigure()
  $f.Region = New-Object Drawing.Region $p
})
$f.Add_Paint({
  param($s, $e)
  $e.Graphics.SmoothingMode = 'AntiAlias'
  $pen = New-Object Drawing.Pen ([Drawing.Color]::FromArgb(24, 180, 255)), 2
  $e.Graphics.DrawRectangle($pen, 1, 1, $W - 3, $H - 3)
})

$pic = New-Object Windows.Forms.PictureBox
$pic.Image = [Drawing.Image]::FromFile($robot); $pic.SizeMode = 'Zoom'
$pic.Location = New-Object Drawing.Point 10, 18; $pic.Size = New-Object Drawing.Size 92, 92
$pic.BackColor = $f.BackColor

function L($text, $top, $size, $style, $color, $height) {
  $l = New-Object Windows.Forms.Label
  $l.Text = $text; $l.AutoSize = $false; $l.AutoEllipsis = $true
  $l.Location = New-Object Drawing.Point 110, $top; $l.Size = New-Object Drawing.Size ($W - 124), $height
  $l.Font = New-Object Drawing.Font ([string]'Segoe UI'), ([single]$size), ([Drawing.FontStyle]$style)
  $l.ForeColor = $color; $l.BackColor = $f.BackColor
  $f.Controls.Add($l); $l
}
$labels = @(
  (L ([string]$d.title) 12 8.5 'Bold' ([Drawing.Color]::FromArgb(57, 198, 255)) 18),
  (L ([string]$d.from) 31 10.5 'Bold' ([Drawing.Color]::White) 22),
  (L ([string]$d.subject) 54 9.5 'Regular' ([Drawing.Color]::FromArgb(207, 238, 255)) 20),
  (L ([string]$d.preview) 76 8.5 'Regular' ([Drawing.Color]::FromArgb(130, 160, 185)) 40)
)
$f.Controls.Add($pic)

$open = {
  $u = [string]$d.url
  # only links to these sites are opened: the email or the job itself
  if ($u -match '^https://(mail\.google\.com|www\.linkedin\.com|in\.indeed\.com|www\.glassdoor\.co\.in|www\.naukri\.com)/') { Start-Process $u }
  $f.Close()
}
$f.Add_Click($open); $pic.Add_Click($open); $labels | ForEach-Object { $_.Add_Click($open) }

# slide up + fade in, wait, fade out (pauses while the mouse is over it)
$t = New-Object Windows.Forms.Timer; $t.Interval = 15
$script:phase = 'in'; $script:shown = 0
$t.Add_Tick({
  switch ($script:phase) {
    'in' {
      $f.Top = [int]($f.Top - [Math]::Max(1, ($f.Top - $yEnd) / 6)); $f.Opacity = [Math]::Min(0.96, $f.Opacity + 0.08)
      if ($f.Top -le $yEnd + 1) { $f.Top = $yEnd; $script:phase = 'wait' }
    }
    'wait' {
      if (-not $f.Bounds.Contains([Windows.Forms.Cursor]::Position)) { $script:shown += 15 }
      if ($script:shown -ge 9000) { $script:phase = 'out' }
    }
    'out' { $f.Opacity -= 0.06; if ($f.Opacity -le 0.02) { $t.Stop(); $f.Close() } }
  }
})
$f.Add_Shown({ $t.Start() })
[System.Media.SystemSounds]::Asterisk.Play()
[Windows.Forms.Application]::Run($f)
