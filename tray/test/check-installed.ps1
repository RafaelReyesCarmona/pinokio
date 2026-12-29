# Installs dist-win32/Pinokio.exe the way a user gets it and checks that the
# installed program starts: window, server and tray icon.
$ErrorActionPreference = 'Stop'
$installer = Resolve-Path "$PSScriptRoot/../../dist-win32/Pinokio.exe"
$out = Join-Path ([IO.Path]::GetTempPath()) 'pinokio-installed'
New-Item -ItemType Directory -Force $out | Out-Null
$env:PINOKIO_HOME = Join-Path $out 'home'
$env:ELECTRON_ENABLE_LOGGING = '1'
$from = Get-Date

Start-Process $installer -ArgumentList '/S' -Wait
$exe = "$env:LOCALAPPDATA\Programs\Pinokio\Pinokio.exe"
if (-not (Test-Path $exe)) {
  Get-ChildItem "$env:LOCALAPPDATA\Programs" -Recurse -Depth 1 | Select-Object FullName
  throw "Not installed at $exe"
}
Write-Output 'ok - installed'

$process = Start-Process $exe -PassThru -RedirectStandardOutput "$out\stdout.txt" -RedirectStandardError "$out\stderr.txt"
$window = $false; $server = $false; $tray = $false
foreach ($i in 1..90) {
  Start-Sleep 1
  if ($process.HasExited) { break }
  $window = $window -or [bool](Get-Process Pinokio -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 })
  $server = $server -or (Test-NetConnection localhost -Port 42000 -InformationLevel Quiet -WarningAction SilentlyContinue)
  $logs = @("$out\stdout.txt") + @(Get-ChildItem "$env:PINOKIO_HOME\logs" -Filter *.txt -ErrorAction SilentlyContinue | ForEach-Object FullName)
  $tray = $tray -or [bool](Select-String -Path $logs -SimpleMatch '[tray] ready' -ErrorAction SilentlyContinue)
  if ($window -and $server -and $tray) { break }
}
$exited = $process.HasExited
Write-Output "window=$window server=$server tray=$tray exited=$exited code=$(if ($exited) { $process.ExitCode })"
if ($window -and $server -and $tray -and -not $exited) {
  Write-Output 'ok - the installed program starts'
  Get-Process Pinokio -ErrorAction SilentlyContinue | Stop-Process -Force
  exit 0
}
foreach ($file in @("$out\stdout.txt", "$out\stderr.txt") + @(Get-ChildItem "$env:PINOKIO_HOME\logs" -Filter *.txt -ErrorAction SilentlyContinue | ForEach-Object FullName)) {
  Write-Output "--- $file"; Get-Content $file -Tail 80 -ErrorAction SilentlyContinue
}
Get-Process Pinokio -ErrorAction SilentlyContinue | Format-Table Id, MainWindowHandle, MainWindowTitle
Get-WinEvent -FilterHashtable @{ LogName = 'Application'; Level = 2; StartTime = $from } -ErrorAction SilentlyContinue | Select-Object -First 5 | Format-List TimeCreated, Message
throw 'The installed program did not start correctly'
