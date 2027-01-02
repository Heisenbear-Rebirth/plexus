# Before the computer goes off: closes the windows of all programs as their close
# buttons would, one after the other, and waits until they have gone. Nothing is
# ever forced: a program that asks something keeps its window, and is reported
# as still open.
#   close-apps.ps1 -Whole 'Code|ChatGPT' [-Quit 'C:\...\a.exe|...'] [-Not '12,34'] [-Seconds 90] [-Only '123,456']
# The programs in -Whole have to leave altogether; of the others only the
# windows matter, what stays in the tray is left to Windows. Those in -Quit are
# tray programs that the user wants to end first, whether a window of theirs is
# open or not. What only hides to the tray
# (as ChatGPT does) is asked to end the way Windows installers ask, through the
# Restart Manager without its force flag.
# Each line of the output is one program's state: closing, closed, background
# (its windows are gone, a part of it stays in the tray), system (it runs as
# administrator, so only Windows can close it) or open.
param([string]$Whole = '', [string]$Quit = '', [string]$Not = '', [int]$Seconds = 90, [string]$Only = '')
$ErrorActionPreference = 'Stop'
# Straight to the output: with its encoding changed, Windows would give names in English.
$out = [Console]::OpenStandardOutput(); function Write-Text([string]$text) { $bytes = [Text.Encoding]::UTF8.GetBytes($text); $out.Write($bytes, 0, $bytes.Length); $out.Flush() }
Add-Type -Path (Join-Path $PSScriptRoot 'windows.cs')
function Write-State($app, $state) { if ($app.State -ne $state) { $app.State = $state; Write-Text ((@{ app = $app.Name; name = $app.Title; state = $state } | ConvertTo-Json -Compress) + "`n") } }
function Get-Title($process) { $text = $process.Description; if ($text) { $text.Trim() } else { $process.ProcessName } }
$allowed = @($Only -split ',' | Where-Object { $_ } | ForEach-Object { [int]$_ }); $spared = @($Not -split ',' | Where-Object { $_ } | ForEach-Object { [int]$_ })
$session = (Get-Process -Id $PID).SessionId; $running = @(Get-Process | Where-Object { $_.SessionId -eq $session -and $spared -notcontains $_.Id -and (-not $allowed.Count -or $allowed -contains $_.Id) })
$complete = @($Whole -split '\|' | Where-Object { $_ }); $wanted = @($Quit -split '\|' | Where-Object { $_ }); $list = @(); $byId = @{}; foreach ($p in $running) { $byId[$p.Id] = $p }
# The desktop, the taskbar and the folder windows belong to Windows itself.
$windows = @([PlexusWindows]::All() | Where-Object { -not [PlexusWindows]::Hidden($_[0]) } | ForEach-Object { [pscustomobject]@{ Window = $_[0]; Process = $byId[[PlexusWindows]::Inside($_[0])] } } | Where-Object { $_.Process -and $_.Process.ProcessName -ne 'explorer' })
# The front window goes last: that is the one VS Code opens again next time.
[array]::Reverse($windows)
foreach ($group in @($windows | Group-Object { $_.Process.ProcessName })) {
  $first = $group.Group[0].Process; $mains = @($group.Group | ForEach-Object { $_.Process.Id }); $tray = $wanted -contains $first.Path
  if ($tray) { $mains += @($running | Where-Object { $_.Path -eq $first.Path } | Sort-Object StartTime | Select-Object -First 1).Id }
  # How long it may take to leave by itself, once its windows are gone: one from the tray only hides there.
  $list += [pscustomobject]@{ Name = $group.Name; Title = (Get-Title $first); State = ''; Whole = $tray -or $complete -contains $group.Name; Patience = $(if ($tray) { 2 } else { 12 }); Todo = [System.Collections.Queue]@($group.Group | ForEach-Object { $_.Window }); Mains = @($mains | Select-Object -Unique); Current = 0; Since = [datetime]::MinValue; Bare = $null }
}
# Only in the tray: the first process is the program, the others belong to it.
$shown = @($list | ForEach-Object { $_.Name })
foreach ($group in @($running | Where-Object { $shown -notcontains $_.ProcessName -and ($complete -contains $_.ProcessName -or $wanted -contains $_.Path) } | Group-Object ProcessName)) {
  $first = $group.Group | Sort-Object StartTime | Select-Object -First 1
  $list += [pscustomobject]@{ Name = $group.Name; Title = (Get-Title $first); State = 'background'; Whole = $true; Mains = @($first.Id) }
}
foreach ($app in $list) { if ($app.State -ne 'background') { Write-State $app 'closing' } }
$until = (Get-Date).AddSeconds($Seconds)
while ($true) {
  $all = @([PlexusWindows]::All()); $now = Get-Date; $busy = $false
  foreach ($app in $list) {
    if ($app.State -in 'closed', 'background', 'system') { continue }
    $alive = @($app.Mains | Where-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue })
    if (-not $alive.Count) { Write-State $app 'closed'; continue }
    $open = @($all | Where-Object { $alive -contains [PlexusWindows]::Inside($_[0]) -and -not [PlexusWindows]::Hidden($_[0]) })
    if ($open.Count) {
      $app.Bare = $null
      # The next one, once this one is gone or has had 12 seconds.
      $still = @($open | Where-Object { $_[0] -eq $app.Current }).Count -gt 0
      if ($app.Todo.Count -and (-not $still -or ($now - $app.Since).TotalSeconds -gt 12)) { $next = $app.Todo.Dequeue(); $app.Current = $next; $app.Since = $now; if (-not [PlexusWindows]::Close($next) -and [PlexusWindows]::Exists($next)) { Write-State $app 'system'; continue } }
    } else {
      if ($null -eq $app.Bare) { $app.Bare = $now }
      if (-not $app.Whole -and ($now - $app.Bare).TotalSeconds -gt 1) { Write-State $app 'closed'; continue }
      if (($now - $app.Bare).TotalSeconds -gt $app.Patience) { Write-State $app 'background'; continue }
    }
    $busy = $true
  }
  if (-not $busy) { break }
  if ($now -gt $until) { foreach ($app in $list) { if ($app.State -eq 'closing') { Write-State $app 'open' } }; break }
  Start-Sleep -Milliseconds 200
}
# Last, and only if nothing else keeps the computer on: what stays in the tray.
if (-not @($list | Where-Object { $_.State -eq 'open' }).Count) {
  foreach ($app in @($list | Where-Object { $_.State -eq 'background' })) {
    foreach ($id in $app.Mains) { $main = Get-Process -Id $id -ErrorAction SilentlyContinue; if ($main) { try { [void][PlexusWindows]::Ask($id, $main.StartTime.ToFileTime()); [void]$main.WaitForExit(3000) } catch { } } }
    if (-not @($app.Mains | Where-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue }).Count) { Write-State $app 'closed' }
  }
}
Write-Text "{`"done`":true}`n"
