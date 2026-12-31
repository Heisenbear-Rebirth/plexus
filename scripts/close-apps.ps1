# Closes the windows of the named apps as their close buttons would, one after
# the other, and waits until the apps have gone. Nothing is ever forced: an app
# that asks something keeps its window, and is reported as still open.
#   close-apps.ps1 -Apps 'Code|ChatGPT' [-Seconds 90] [-Only '123,456']
# An app that only hides to the tray (as ChatGPT does) is asked to end the way
# Windows installers ask, through the Restart Manager without its force flag.
# Each line of the output is one app's state: closing, closed, background (its
# windows are gone, a part of it stays in the tray) or open.
param([Parameter(Mandatory = $true)][string]$Apps, [int]$Seconds = 90, [string]$Only = '')
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class PlexusWindows {
  delegate bool Each(IntPtr window, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr data);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr window, uint which);
  [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr window);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr window, int index);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32.dll", SetLastError = true)] static extern bool PostMessage(IntPtr window, uint message, IntPtr a, IntPtr b);
  // The windows a user would see as such, the front one first.
  public static List<long[]> All() {
    var found = new List<long[]>();
    EnumWindows((window, data) => {
      uint process; GetWindowThreadProcessId(window, out process);
      bool tool = (GetWindowLong(window, -20) & 0x08000080) != 0; // WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW
      if (IsWindowVisible(window) && !tool && GetWindow(window, 4) == IntPtr.Zero && GetWindowTextLength(window) > 0) found.Add(new long[] { window.ToInt64(), process });
      return true;
    }, IntPtr.Zero);
    return found;
  }
  public static bool Close(long window) { return PostMessage(new IntPtr(window), 0x0010, IntPtr.Zero, IntPtr.Zero); } // WM_CLOSE

  [StructLayout(LayoutKind.Sequential)] struct Process { public int Id; public System.Runtime.InteropServices.ComTypes.FILETIME Started; }
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmStartSession(out uint session, int flags, System.Text.StringBuilder key);
  [DllImport("rstrtmgr.dll")] static extern int RmEndSession(uint session);
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmRegisterResources(uint session, uint files, string[] names, uint count, Process[] processes, uint services, string[] serviceNames);
  [DllImport("rstrtmgr.dll")] static extern int RmShutdown(uint session, uint flags, IntPtr progress);
  // Tells a process that its session is ending, and waits for it to leave.
  // With flags 0 Windows never ends it itself; it may say no.
  public static int Ask(int id, long started) {
    uint session; int result = RmStartSession(out session, 0, new System.Text.StringBuilder(64)); if (result != 0) return result;
    try {
      var one = new Process[1]; one[0].Id = id; one[0].Started.dwHighDateTime = (int)(started >> 32); one[0].Started.dwLowDateTime = unchecked((int)started);
      result = RmRegisterResources(session, 0, null, 1, one, 0, null);
      return result != 0 ? result : RmShutdown(session, 0, IntPtr.Zero);
    } finally { RmEndSession(session); }
  }
}
'@
function Write-State($app, $state) { if ($app.State -ne $state) { $app.State = $state; [Console]::Out.WriteLine((@{ app = $app.Name; state = $state } | ConvertTo-Json -Compress)); [Console]::Out.Flush() } }
$allowed = @($Only -split ',' | Where-Object { $_ } | ForEach-Object { [int]$_ })
$list = @()
foreach ($name in ($Apps -split '\|')) {
  $ids = @(Get-Process -Name $name -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
  if ($allowed.Count) { $ids = @($ids | Where-Object { $allowed -contains $_ }) }
  if (-not $ids.Count) { continue }
  $windows = @([PlexusWindows]::All() | Where-Object { $ids -contains [int]$_[1] })
  if (-not $windows.Count) {
    # Only in the tray: its first process is the app, the others belong to it.
    $first = Get-Process -Id $ids -ErrorAction SilentlyContinue | Sort-Object StartTime | Select-Object -First 1
    if ($first) { $list += [pscustomobject]@{ Name = $name; State = 'background'; Mains = @($first.Id) } }
    continue
  }
  # The front window goes last: that is the one VS Code opens again next time.
  [array]::Reverse($windows)
  $list += [pscustomobject]@{ Name = $name; State = ''; Todo = [System.Collections.Queue]$windows; Mains = @($windows | ForEach-Object { [int]$_[1] } | Select-Object -Unique); Current = 0; Since = [datetime]::MinValue; Bare = $null }
}
foreach ($app in $list) { if ($app.State -ne 'background') { Write-State $app 'closing' } }
$until = (Get-Date).AddSeconds($Seconds)
while ($true) {
  $all = @([PlexusWindows]::All()); $now = Get-Date; $busy = $false
  foreach ($app in $list) {
    if ($app.State -in 'closed', 'background') { continue }
    $alive = @($app.Mains | Where-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue })
    if (-not $alive.Count) { Write-State $app 'closed'; continue }
    $open = @($all | Where-Object { $alive -contains [int]$_[1] })
    if ($open.Count) {
      $app.Bare = $null
      # The next one, once this one is gone or has had 12 seconds.
      $still = @($open | Where-Object { $_[0] -eq $app.Current }).Count -gt 0
      if ($app.Todo.Count -and (-not $still -or ($now - $app.Since).TotalSeconds -gt 12)) { $next = $app.Todo.Dequeue(); $app.Current = $next[0]; $app.Since = $now; [void][PlexusWindows]::Close($next[0]) }
    } else {
      if ($null -eq $app.Bare) { $app.Bare = $now }
      if (($now - $app.Bare).TotalSeconds -gt 12) { Write-State $app 'background'; continue }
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
[Console]::Out.WriteLine('{"done":true}')
