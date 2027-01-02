# The programs in front of the user and in the tray, for a paired phone and the
# settings. Without arguments it only looks. Closing is what the close button
# does, and quitting is what an installer asks for: nothing is ever forced.
#   programs.ps1 [-Icons]
#   programs.ps1 -Close '<window>:<process>:<started>|...' -Quit '<process>:<started>|...'
# Each part is checked again first, so that a number which Windows has given to
# something else by now closes nothing.
param([string]$Close = '', [string]$Quit = '', [switch]$Icons, [int]$Seconds = 10)
$ErrorActionPreference = 'Stop'
# Straight to the output: with its encoding changed, Windows would give names in English.
$out = [Console]::OpenStandardOutput(); function Write-Text([string]$text) { $bytes = [Text.Encoding]::UTF8.GetBytes($text); $out.Write($bytes, 0, $bytes.Length); $out.Flush() }
Add-Type -Path (Join-Path $PSScriptRoot 'windows.cs')
function Get-Started($process) { try { $process.StartTime.ToFileTimeUtc() } catch { 0 } } # Not told of a program that runs as administrator.
function Get-Same($id, $started) { $p = Get-Process -Id $id -ErrorAction SilentlyContinue; if ($p -and (Get-Started $p) -eq [long]$started) { $p } }

if ($Close -or $Quit) {
  $asked = @(); $result = @{}
  foreach ($part in @($Close -split '\|' | Where-Object { $_ })) {
    $window, $id, $started = $part -split ':'
    if (-not (Get-Same $id $started) -or -not [PlexusWindows]::Exists([long]$window) -or [PlexusWindows]::Inside([long]$window) -ne [int]$id) { $result[$part] = 'closed'; continue }
    if ([PlexusWindows]::Close([long]$window)) { $asked += $part } else { $result[$part] = 'system' }
  }
  foreach ($part in @($Quit -split '\|' | Where-Object { $_ })) {
    $id, $started = $part -split ':'; $p = Get-Same $id $started
    if ($p) { try { [void][PlexusWindows]::Ask([int]$id, $p.StartTime.ToFileTime()); [void]$p.WaitForExit(4000) } catch { } }
    $result[$part] = if (Get-Same $id $started) { 'open' } else { 'closed' }
  }
  $until = (Get-Date).AddSeconds($Seconds)
  while (@($asked | Where-Object { [PlexusWindows]::Exists([long]($_ -split ':')[0]) }).Count -and (Get-Date) -lt $until) { Start-Sleep -Milliseconds 150 }
  foreach ($part in $asked) { $result[$part] = if ([PlexusWindows]::Exists([long]($part -split ':')[0])) { 'open' } else { 'closed' } }
  Write-Text (ConvertTo-Json $result -Compress); exit
}

$session = (Get-Process -Id $PID).SessionId; $running = @(Get-Process | Where-Object { $_.SessionId -eq $session }); $byId = @{}; foreach ($p in $running) { $byId[$p.Id] = $p }
function Get-Entry($p) { $text = $p.Description; if (-not $text) { $text = $p.ProcessName }; @{ process = $p.Id; started = [string](Get-Started $p); program = $p.ProcessName; name = $text.Trim(); file = $p.Path } }
$windows = @(); foreach ($w in [PlexusWindows]::All()) {
  if ([PlexusWindows]::Hidden($w[0])) { continue }; $p = $byId[[PlexusWindows]::Inside($w[0])]; if (-not $p) { continue }
  $entry = Get-Entry $p; $entry.window = [string]$w[0]; $entry.title = [PlexusWindows]::Title($w[0]); $windows += $entry
}
# Windows keeps every icon that has ever been in the tray, for its own settings. Of the programs that run now, except
# Windows' own, it is asked for each whether the icon is there. A program may well have a window open too.
$places = @{ '{F38BF404-1D43-42F2-9305-67DE0B28FC23}' = $env:SystemRoot; '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}' = "$env:SystemRoot\System32"; '{D65231B0-B2F1-4857-A4CE-A8E7C6EA7D27}' = "$env:SystemRoot\SysWOW64"; '{6D809377-6AF0-444B-8957-A3773F02200E}' = $env:ProgramFiles; '{7C5A40EF-A0FB-4BFC-874A-C0F2E0B9FA8E}' = ${env:ProgramFiles(x86)}; '{F1B32785-6FBA-4FCF-9D55-7B8E7F157091}' = $env:LOCALAPPDATA; '{3EB685DB-65F9-4CF6-A03A-E3EF65729F3D}' = $env:APPDATA }
$known = @{}; foreach ($key in @(Get-ChildItem 'HKCU:\Control Panel\NotifyIconSettings' -ErrorAction SilentlyContinue)) {
  $path = [string]$key.GetValue('ExecutablePath'); if ($path -match '^(\{[0-9A-Fa-f-]+\})(.*)$') { $place = $places[$Matches[1].ToUpper()]; if (-not $place) { continue }; $path = $place + $Matches[2] }
  if ($path) { $known[$path.ToLower()] = @($known[$path.ToLower()]) + @{ number = $key.GetValue('UID'); item = $key.GetValue('IconGuid') } }
}
function Test-Tray($processes, $icons) {
  foreach ($icon in @($icons | Where-Object { $_ })) {
    if ($icon.item) { if ([PlexusWindows]::InTray(0, 0, [Guid]$icon.item)) { return $true }; continue }
    if ($null -eq $icon.number) { continue }; $number = [BitConverter]::ToUInt32([BitConverter]::GetBytes([long]$icon.number), 0)
    foreach ($p in $processes) { foreach ($window in @($owned[$p.Id] | Where-Object { $_ })) { if ([PlexusWindows]::InTray($window, $number, [Guid]::Empty)) { return $true } } }
  }
  $false
}
$front = @($windows | ForEach-Object { $_.program }); $owned = [PlexusWindows]::ByProcess(); $tray = @()
foreach ($group in @($running | Where-Object { $_.Path -and $known[$_.Path.ToLower()] -and -not $_.Path.StartsWith($env:SystemRoot, 'OrdinalIgnoreCase') } | Group-Object Path)) {
  if (-not (Test-Tray $group.Group $known[$group.Name.ToLower()])) { continue }
  $entry = Get-Entry ($group.Group | Sort-Object { Get-Started $_ } | Select-Object -First 1); $entry.open = $front -contains $entry.program; $tray += $entry
}
$pictures = @{}
if ($Icons) {
  Add-Type -AssemblyName System.Drawing
  foreach ($file in @(@($windows) + @($tray) | ForEach-Object { $_.file } | Where-Object { $_ } | Select-Object -Unique)) {
    try { $icon = [System.Drawing.Icon]::ExtractAssociatedIcon($file); $bitmap = $icon.ToBitmap(); $memory = New-Object IO.MemoryStream; $bitmap.Save($memory, [System.Drawing.Imaging.ImageFormat]::Png); $pictures[$file] = [Convert]::ToBase64String($memory.ToArray()); $icon.Dispose(); $bitmap.Dispose() } catch { }
  }
}
Write-Text (ConvertTo-Json @{ windows = @($windows); tray = @($tray); icons = $pictures } -Depth 4 -Compress)
