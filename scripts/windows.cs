// What Windows knows about the programs in front of the user, for close-apps.ps1
// and programs.ps1. Nothing here ends a program by force.
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class PlexusWindows {
  delegate bool Each(IntPtr window, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr data);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr window);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr window, uint which);
  [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr window);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int length);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder text, int length);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr window, int index);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr window, Each each, IntPtr data);
  [DllImport("user32.dll", SetLastError = true)] static extern bool PostMessage(IntPtr window, uint message, IntPtr a, IntPtr b);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out int value, int size);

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
  // A window that Windows keeps but does not show, such as that of a Store app
  // that rests. One on another desktop is covered the same way, but counts.
  public static bool Hidden(long window) {
    int cloak; if (DwmGetWindowAttribute(new IntPtr(window), 14, out cloak, 4) != 0 || cloak == 0) return false;
    string kind = Class(window); return (cloak & 1) != 0 || kind == "ApplicationFrameWindow" || kind == "Windows.UI.Core.CoreWindow";
  }
  public static bool Exists(long window) { return IsWindow(new IntPtr(window)) && IsWindowVisible(new IntPtr(window)); }
  public static string Title(long window) { var text = new StringBuilder(300); GetWindowText(new IntPtr(window), text, text.Capacity); return text.ToString(); }
  public static string Class(long window) { var text = new StringBuilder(200); GetClassName(new IntPtr(window), text, text.Capacity); return text.ToString(); }
  public static int Owner(long window) { uint process; GetWindowThreadProcessId(new IntPtr(window), out process); return (int)process; }
  // Windows draws the frame of a Store app itself; the app is inside it.
  public static int Inside(long window) { int frame = Owner(window), found = frame; EnumChildWindows(new IntPtr(window), (child, data) => { uint process; GetWindowThreadProcessId(child, out process); if (process != frame) { found = (int)process; return false; } return true; }, IntPtr.Zero); return found; }
  // Exactly what the close button sends. A bare WM_CLOSE looks like the Task
  // Manager to some programs, which then end without asking about unsaved work.
  // Refused by Windows (false) for a program that runs as administrator.
  public static bool Close(long window) { return PostMessage(new IntPtr(window), 0x0112, new IntPtr(0xF060), IntPtr.Zero); } // WM_SYSCOMMAND, SC_CLOSE

  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string kind, string title);
  [StructLayout(LayoutKind.Sequential)] struct Icon { public int Size; public IntPtr Window; public uint Number; public Guid Item; }
  [StructLayout(LayoutKind.Sequential)] struct Place { public int Left, Top, Right, Bottom; }
  [DllImport("shell32.dll")] static extern int Shell_NotifyIconGetRect(ref Icon icon, out Place place);
  // All windows of each process, also those that nobody can see: one of them has the icon in the tray.
  public static Dictionary<int, List<long>> ByProcess() {
    var found = new Dictionary<int, List<long>>();
    Action<IntPtr> add = window => { int process = Owner(window.ToInt64()); List<long> list; if (!found.TryGetValue(process, out list)) found[process] = list = new List<long>(); list.Add(window.ToInt64()); };
    EnumWindows((window, data) => { add(window); return true; }, IntPtr.Zero);
    for (IntPtr window = IntPtr.Zero; (window = FindWindowEx(new IntPtr(-3), window, null, null)) != IntPtr.Zero; ) add(window); // HWND_MESSAGE
    return found;
  }
  // Whether this icon is in the tray now, shown or behind the arrow. An icon has either a name of its own or a window and a number.
  public static bool InTray(long window, uint number, Guid item) {
    var icon = new Icon { Window = new IntPtr(window), Number = number, Item = item }; icon.Size = Marshal.SizeOf(icon);
    Place place; return Shell_NotifyIconGetRect(ref icon, out place) == 0;
  }

  [StructLayout(LayoutKind.Sequential)] struct Process { public int Id; public System.Runtime.InteropServices.ComTypes.FILETIME Started; }
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmStartSession(out uint session, int flags, StringBuilder key);
  [DllImport("rstrtmgr.dll")] static extern int RmEndSession(uint session);
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmRegisterResources(uint session, uint files, string[] names, uint count, Process[] processes, uint services, string[] serviceNames);
  [DllImport("rstrtmgr.dll")] static extern int RmShutdown(uint session, uint flags, IntPtr progress);
  // Tells a process that its session is ending, and waits for it to leave.
  // With flags 0 Windows never ends it itself; it may say no.
  public static int Ask(int id, long started) {
    uint session; int result = RmStartSession(out session, 0, new StringBuilder(64)); if (result != 0) return result;
    try {
      var one = new Process[1]; one[0].Id = id; one[0].Started.dwHighDateTime = (int)(started >> 32); one[0].Started.dwLowDateTime = unchecked((int)started);
      result = RmRegisterResources(session, 0, null, 1, one, 0, null);
      return result != 0 ? result : RmShutdown(session, 0, IntPtr.Zero);
    } finally { RmEndSession(session); }
  }
}
