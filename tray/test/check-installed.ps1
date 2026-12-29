# Installs dist-win32/Pinokio.exe the way a user gets it and uses the icon the
# way a user does: clicks, menu, closing the window, quitting, and starting
# hidden with Windows. Leaves pictures in dist-win32/pictures.
$ErrorActionPreference = 'Stop'
$installer = Resolve-Path "$PSScriptRoot/../../dist-win32/Pinokio.exe"
$out = Join-Path ([IO.Path]::GetTempPath()) 'pinokio-installed'
$pictures = "$PSScriptRoot/../../dist-win32/pictures"
New-Item -ItemType Directory -Force $out, $pictures | Out-Null
$env:PINOKIO_HOME = Join-Path $out 'home'
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'

Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -Namespace Win -Name Api -MemberDefinition @'
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string name, string title);
[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, uint message, IntPtr w, IntPtr l);
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
[StructLayout(LayoutKind.Sequential)] public struct Icon { public uint Size; public IntPtr Window; public uint Id; public Guid Guid; }
[StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
[DllImport("shell32.dll")] public static extern int Shell_NotifyIconGetRect(ref Icon icon, out Rect place);
'@

$clock = [Diagnostics.Stopwatch]::StartNew()
function Until($what, $check, $limit = 90) {
  $began = $clock.Elapsed.TotalSeconds
  while (-not (& $check)) {
    if ($clock.Elapsed.TotalSeconds - $began -gt $limit) { throw "timed out: $what" }
    Start-Sleep -Milliseconds 100
  }
  Write-Output ('ok - {0} ({1:n1} s)' -f $what, ($clock.Elapsed.TotalSeconds - $began))
}
function Icons { @(Get-Process pinokio-tray -ErrorAction SilentlyContinue) }
function Find-Pinokio($pattern) {
  @(Get-CimInstance Win32_Process -Filter "Name='Pinokio.exe'" | Where-Object { $_.CommandLine -match $pattern })
}
function Engine { Find-Pinokio 'engine\.js' }
function Window { @(Get-Process Pinokio -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle }) }
function Server {
  try { (Invoke-WebRequest http://localhost:42000/ -UseBasicParsing -TimeoutSec 3).StatusCode -eq 200 } catch { $false }
}
function Tell-Icon($message) { # what Windows sends when the icon is clicked
  $window = [Win.Api]::FindWindow('PinokioTray', [NullString]::Value)
  if ($window -eq [IntPtr]::Zero) { throw 'the icon does not answer' }
  [Win.Api]::PostMessage($window, 0x8001, [IntPtr]::Zero, [IntPtr]$message) | Out-Null
}
function Icon-Shown { # asks Windows whether the icon is by the clock or behind the arrow
  $icon = New-Object Win.Api+Icon
  $icon.Size = [Runtime.InteropServices.Marshal]::SizeOf($icon)
  $icon.Window = [Win.Api]::FindWindow('PinokioTray', [NullString]::Value)
  $icon.Id = 1
  $place = New-Object Win.Api+Rect
  # 0: by the clock. 1: behind the arrow, where Windows puts it from the second
  # start on, until the user drags it out. Negative: there is no icon.
  [Win.Api]::Shell_NotifyIconGetRect([ref]$icon, [ref]$place) -ge 0
}
function Click-Icon { Tell-Icon 0x400 }
function Open-Menu {
  $screen = [Windows.Forms.Screen]::PrimaryScreen.WorkingArea
  [Win.Api]::SetCursorPos($screen.Right - 420, $screen.Bottom - 10) | Out-Null
  Tell-Icon 0x7B
  Until 'the menu opens' { [Win.Api]::FindWindow('#32768', [NullString]::Value) -ne [IntPtr]::Zero } 10
  Start-Sleep -Milliseconds 500
}
function Press($key, $times = 1) {
  foreach ($i in 1..$times) {
    [Win.Api]::keybd_event($key, 0, 0, [UIntPtr]::Zero); [Win.Api]::keybd_event($key, 0, 2, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 100
  }
}
function Choose-FromEnd($place) { Open-Menu; Press 0x26 $place; Press 0x0D }
function Picture($name) {
  $size = [Windows.Forms.Screen]::PrimaryScreen.Bounds
  $image = New-Object Drawing.Bitmap $size.Width, $size.Height
  [Drawing.Graphics]::FromImage($image).CopyFromScreen(0, 0, 0, 0, $image.Size)
  $image.Save("$pictures/$name.png")
}
function Memory { # private memory of all of Pinokio, in MB
  [math]::Round((Get-Process Pinokio, pinokio-tray -ErrorAction SilentlyContinue | Measure-Object PrivateMemorySize64 -Sum).Sum / 1MB)
}

function Test-Installed {
  Start-Process $installer -ArgumentList '/S' -Wait
  $folder = "$env:LOCALAPPDATA\Programs\Pinokio"
  $exe = "$folder\Pinokio.exe"
  if (-not (Test-Path $exe)) { throw "Not installed at $exe" }
  Write-Output 'ok - installed'

  Start-Process $exe
  Until 'the icon is there' { (Icons).Count -eq 1 -and (Icon-Shown) }
  Until 'the window opens' { (Window).Count -ge 1 }
  Until 'Pinokio answers' { Server }
  Start-Sleep 5
  Picture 'window'

  # What Pinokio does after installing components.
  $engine = (Engine)[0].ProcessId
  Invoke-WebRequest http://localhost:42000/restart -Method Post -UseBasicParsing -TimeoutSec 60 | Out-Null
  Start-Sleep 3
  Until 'Pinokio answers after restarting itself' { Server }
  if ((Icons).Count -ne 1) { throw 'there is more than one icon' }
  if ((Engine).Count -ne 1 -or (Engine)[0].ProcessId -ne $engine) { throw 'the engine is not the same' }
  Write-Output 'ok - still one icon'

  (Window)[0].CloseMainWindow() | Out-Null
  Until 'closing the window ends Electron' { (Find-Pinokio '.').Count -eq (Engine).Count } 20
  Start-Sleep 2
  if (-not (Server)) { throw 'the engine stopped with the window' }
  Write-Output "ok - it keeps running in the background with $(Memory) MB"

  Click-Icon
  Until 'a click opens the window again' { (Window).Count -ge 1 } 30
  Open-Menu; Picture 'menu'; Press 0x1B

  Choose-FromEnd 4 # start with Windows
  Until 'starting with Windows is on' { (Get-ItemProperty $run).Pinokio -match 'pinokio-tray\.exe' } 10

  Stop-Process -Id $engine -Force
  Until 'the engine is gone' { (Engine).Count -eq 0 } 10
  Start-Sleep 1
  Click-Icon
  Until 'a click brings it back' { Server } 60

  Choose-FromEnd 1 # quit
  Until 'quit ends everything' { (Icons).Count -eq 0 -and (Find-Pinokio '.').Count -eq 0 } 30

  $command = (Get-ItemProperty $run).Pinokio
  $began = $clock.Elapsed.TotalSeconds
  Start-Process $command.Trim('"')
  Until 'started with Windows: the icon' { (Icons).Count -eq 1 -and (Icon-Shown) } 10
  Until 'started with Windows: Pinokio answers' { Server }
  Start-Sleep 5
  if ((Window).Count -ne 0) { throw 'it opened a window' }
  if (-not (Icon-Shown)) { throw 'the icon is gone' }
  Write-Output "ok - hidden, with $(Memory) MB"
  Open-Menu; Picture 'menu-hidden'; Press 0x1B

  # Installing a new version while it is running.
  Start-Process $installer -ArgumentList '/S' -Wait
  if (-not (Test-Path $exe)) { throw 'the second install failed' }
  Start-Process $exe
  Until 'it works after installing over it' { (Icons).Count -eq 1 -and (Window).Count -ge 1 -and (Server) }
  Choose-FromEnd 1
  Until 'quit ends everything' { (Icons).Count -eq 0 -and (Find-Pinokio '.').Count -eq 0 } 30
}

try {
  Test-Installed
  Remove-ItemProperty $run Pinokio -ErrorAction SilentlyContinue
} catch {
  Write-Output "FAILED: $_"
  Picture 'failed'
  Find-Pinokio '.' | Format-List ProcessId, CommandLine
  $logs = @(Get-ChildItem "$env:APPDATA\Pinokio\*.log", "$env:PINOKIO_HOME\logs\*.txt" -ErrorAction SilentlyContinue)
  foreach ($file in $logs) { Write-Output "--- $file"; Get-Content $file -Tail 60 }
  Get-WinEvent -FilterHashtable @{ LogName = 'Application'; Level = 2 } -MaxEvents 5 -ErrorAction SilentlyContinue | Format-List TimeCreated, Message
  exit 1
}
exit 0
