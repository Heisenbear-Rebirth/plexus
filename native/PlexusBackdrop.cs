// Plexus backdrop reader, for the island's Liquid Glass.
//
// Reads one small region of one display through DXGI Desktop Duplication. The
// desktop arrives as a GPU texture; the region is copied on the GPU and only
// its pixels come back to the CPU, and only when Windows reports a change
// inside the region, or the region itself moved. Windows excluded from
// capture (the island is) are not in the picture.
//
// Arguments: --x X --y Y, a point on the wanted display in virtual-desktop pixels.
// stdin, one command per line:
//   region X Y WIDTH HEIGHT   in the display's pixels
//   rate FPS                  upper limit, 1-120
//   quit
// stdout, per frame: a 32-byte header ("PXBD", sequence, x, y, width, height,
// step, 0 as little-endian 32-bit values) and then (width/step) x (height/step)
// BGRA pixels, rows packed. With step 2 each pixel averages a 2x2 block.
// Exit code 2: duplication is not possible here (the caller falls back).
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

static unsafe class PlexusBackdrop
{
    // ——— COM through vtables: only the handful of methods used here ———
    static IntPtr Slot(IntPtr obj, int index) { return Marshal.ReadIntPtr(Marshal.ReadIntPtr(obj), index * IntPtr.Size); }
    static T Fn<T>(IntPtr obj, int index) where T : class { return (T)(object)Marshal.GetDelegateForFunctionPointer(Slot(obj, index), typeof(T)); }
    static void Release(ref IntPtr obj) { if (obj != IntPtr.Zero) { Fn<ReleaseFn>(obj, 2)(obj); obj = IntPtr.Zero; } }
    static IntPtr Query(IntPtr obj, Guid iid) { IntPtr result; Check(Fn<QueryFn>(obj, 0)(obj, ref iid, out result), "QueryInterface"); return result; }
    static void Check(int hr, string what) { if (hr < 0) throw new Win32Failure(what, hr); }

    class Win32Failure : Exception { public readonly int Code; public Win32Failure(string what, int hr) : base(what + " failed: 0x" + hr.ToString("X8")) { Code = hr; } }

    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int QueryFn(IntPtr self, ref Guid iid, out IntPtr result);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate uint ReleaseFn(IntPtr self);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int EnumFn(IntPtr self, uint index, out IntPtr result);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int OutputDescFn(IntPtr self, out OutputDesc desc);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int DuplicateFn(IntPtr self, IntPtr device, out IntPtr duplication);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate void DuplDescFn(IntPtr self, out DuplDesc desc);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int AcquireFn(IntPtr self, uint timeout, out FrameInfo info, out IntPtr resource);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int RectsFn(IntPtr self, uint size, IntPtr buffer, out uint required);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int ReleaseFrameFn(IntPtr self);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int CreateTextureFn(IntPtr self, ref TextureDesc desc, IntPtr initial, out IntPtr texture);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate void CopyRegionFn(IntPtr self, IntPtr dst, uint dstSub, uint x, uint y, uint z, IntPtr src, uint srcSub, ref Box box);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate void CopyResourceFn(IntPtr self, IntPtr dst, IntPtr src);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int MapFn(IntPtr self, IntPtr resource, uint sub, int type, uint flags, out Mapped mapped);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate void UnmapFn(IntPtr self, IntPtr resource, uint sub);

    [DllImport("msvcrt.dll", CallingConvention = CallingConvention.Cdecl)] static extern int memcmp(byte* a, byte* b, UIntPtr count);
    [DllImport("dxgi.dll")] static extern int CreateDXGIFactory1(ref Guid iid, out IntPtr factory);
    [DllImport("d3d11.dll")] static extern int D3D11CreateDevice(IntPtr adapter, int driverType, IntPtr software, uint flags, IntPtr levels, uint count, uint sdk, out IntPtr device, out int level, out IntPtr context);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct OutputDesc { [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string DeviceName; public int Left, Top, Right, Bottom; public int Attached; public int Rotation; public IntPtr Monitor; }
    [StructLayout(LayoutKind.Sequential)] struct DuplDesc { public uint Width, Height, RefreshNumerator, RefreshDenominator; public int Format, Scanline, Scaling, Rotation, InSystemMemory; }
    [StructLayout(LayoutKind.Sequential)] struct FrameInfo { public long LastPresentTime, LastMouseUpdateTime; public uint AccumulatedFrames; public int RectsCoalesced, ProtectedContentMaskedOut, PointerX, PointerY, PointerVisible; public uint TotalMetadataBufferSize, PointerShapeBufferSize; }
    [StructLayout(LayoutKind.Sequential)] struct TextureDesc { public uint Width, Height, MipLevels, ArraySize; public int Format; public uint SampleCount, SampleQuality; public int Usage; public uint BindFlags, CpuAccessFlags, MiscFlags; }
    [StructLayout(LayoutKind.Sequential)] struct Box { public uint Left, Top, Front, Right, Bottom, Back; }
    [StructLayout(LayoutKind.Sequential)] struct Mapped { public IntPtr Data; public uint RowPitch, DepthPitch; }
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }

    static readonly Guid FactoryId = new Guid("770aae78-f26f-4dba-a829-253c83d1b387");
    static readonly Guid Output1Id = new Guid("00cddea8-939b-4b83-a340-a685226666cc");
    static readonly Guid TextureId = new Guid("6f15aaf2-d208-4e89-9ab4-489535d34f9c");
    const int FormatBgra = 87, UsageDefault = 0, UsageStaging = 3, MapRead = 1;
    const uint CpuRead = 0x20000, BgraSupport = 0x20, SdkVersion = 7;
    const int WaitTimeout = unchecked((int)0x887A0027), AccessLost = unchecked((int)0x887A0026), AccessDenied = unchecked((int)0x80070005);

    // ——— Device, duplication and the GPU copy of the desktop ———
    static IntPtr device, context, output1, duplication, shadow, staging;
    static int width, height, stagingW, stagingH;
    static bool haveShadow;

    static void Open(int px, int py)
    {
        Guid factoryId = FactoryId; IntPtr factory;
        Check(CreateDXGIFactory1(ref factoryId, out factory), "CreateDXGIFactory1");
        try {
            for (uint a = 0; ; a++) {
                IntPtr adapter;
                if (Fn<EnumFn>(factory, 12)(factory, a, out adapter) < 0) break;
                try {
                    for (uint o = 0; ; o++) {
                        IntPtr output;
                        if (Fn<EnumFn>(adapter, 7)(adapter, o, out output) < 0) break;
                        try {
                            OutputDesc desc; Check(Fn<OutputDescFn>(output, 7)(output, out desc), "GetDesc");
                            if (px < desc.Left || px >= desc.Right || py < desc.Top || py >= desc.Bottom) continue;
                            if (desc.Rotation > 1) throw new InvalidOperationException("rotated display");
                            int level;
                            Check(D3D11CreateDevice(adapter, 0, IntPtr.Zero, BgraSupport, IntPtr.Zero, 0, SdkVersion, out device, out level, out context), "D3D11CreateDevice");
                            output1 = Query(output, Output1Id);
                            Duplicate();
                            return;
                        } finally { Release(ref output); }
                    }
                } finally { Release(ref adapter); }
            }
        } finally { Release(ref factory); }
        throw new InvalidOperationException("no display at " + px + "," + py);
    }
    static void Duplicate()
    {
        Release(ref duplication);
        Check(Fn<DuplicateFn>(output1, 22)(output1, device, out duplication), "DuplicateOutput");
        DuplDesc desc; Fn<DuplDescFn>(duplication, 7)(duplication, out desc);
        if (desc.Format != FormatBgra) throw new InvalidOperationException("desktop format " + desc.Format + " (HDR?)");
        if ((int)desc.Width != width || (int)desc.Height != height || shadow == IntPtr.Zero) {
            Release(ref shadow); width = (int)desc.Width; height = (int)desc.Height;
            TextureDesc t = new TextureDesc { Width = desc.Width, Height = desc.Height, MipLevels = 1, ArraySize = 1, Format = FormatBgra, SampleCount = 1, Usage = UsageDefault };
            Check(Fn<CreateTextureFn>(device, 5)(device, ref t, IntPtr.Zero, out shadow), "CreateTexture2D");
        }
        haveShadow = false;
    }

    // ——— Commands from the desktop app ———
    static readonly object gate = new object();
    static int rx, ry, rw, rh, rate = 60;
    static bool regionSet, regionChanged, quit;
    static void ReadCommands()
    {
        try {
            string line;
            while ((line = Console.In.ReadLine()) != null) {
                string[] p = line.Trim().Split(' ');
                lock (gate) {
                    if (p[0] == "quit") { quit = true; return; }
                    if (p[0] == "rate" && p.Length == 2) { int value; if (int.TryParse(p[1], out value)) rate = Math.Max(1, Math.Min(120, value)); }
                    if (p[0] == "region" && p.Length == 5) {
                        int x, y, w, h;
                        if (int.TryParse(p[1], out x) && int.TryParse(p[2], out y) && int.TryParse(p[3], out w) && int.TryParse(p[4], out h) && w > 0 && h > 0) {
                            rx = x; ry = y; rw = w; rh = h; regionSet = true; regionChanged = true;
                        }
                    }
                }
            }
        } catch (IOException) { }
        lock (gate) quit = true;
    }

    // ——— Where did this desktop update change the picture? ———
    // Read once per update: the moved and the redrawn rectangles.
    static IntPtr moves = IntPtr.Zero, dirty = IntPtr.Zero; static uint metaSize, moveBytes, dirtyBytes; static bool everywhere;
    static void ReadChanges(ref FrameInfo info)
    {
        everywhere = info.TotalMetadataBufferSize == 0; moveBytes = dirtyBytes = 0;
        if (everywhere) return;
        if (metaSize < info.TotalMetadataBufferSize) {
            if (moves != IntPtr.Zero) { Marshal.FreeHGlobal(moves); Marshal.FreeHGlobal(dirty); }
            metaSize = info.TotalMetadataBufferSize; moves = Marshal.AllocHGlobal((int)metaSize); dirty = Marshal.AllocHGlobal((int)metaSize);
        }
        if (Fn<RectsFn>(duplication, 10)(duplication, metaSize, moves, out moveBytes) < 0 || Fn<RectsFn>(duplication, 9)(duplication, metaSize, dirty, out dirtyBytes) < 0) everywhere = true;
    }
    static bool Touches(Rect area)
    {
        if (everywhere) return true;
        for (int i = 0; i < moveBytes / 24; i++) if (Overlaps(*(Rect*)((byte*)moves + i * 24 + 8), area)) return true;   // POINT source, RECT destination
        for (int i = 0; i < dirtyBytes / 16; i++) if (Overlaps(((Rect*)dirty)[i], area)) return true;
        return false;
    }
    static bool Overlaps(Rect a, Rect b) { return a.Left < b.Right && b.Left < a.Right && a.Top < b.Bottom && b.Top < a.Bottom; }
    static bool Contains(Rect a, Rect b) { return b.Left >= a.Left && b.Top >= a.Top && b.Right <= a.Right && b.Bottom <= a.Bottom; }

    // ——— The kept copy: only the area around the region, refreshed only when
    // an update touches it. Moving the island is itself a desktop update, so
    // when it leaves that area a fresh picture follows at once. ———
    const int KeepMargin = 320;
    static Rect kept;
    static void Keep(IntPtr texture, Rect area)
    {
        Box box = new Box { Left = (uint)area.Left, Top = (uint)area.Top, Front = 0, Right = (uint)area.Right, Bottom = (uint)area.Bottom, Back = 1 };
        Fn<CopyRegionFn>(context, 46)(context, shadow, 0, (uint)area.Left, (uint)area.Top, 0, texture, 0, ref box);
        kept = area;
    }
    // Returns whether the region's picture may have changed.
    static bool Absorb(IntPtr texture, ref FrameInfo info, Rect region)
    {
        if (!haveShadow) { Fn<CopyResourceFn>(context, 47)(context, shadow, texture); kept = new Rect { Right = width, Bottom = height }; haveShadow = true; return true; }
        if (region.Right <= region.Left) return false;
        Rect wanted = new Rect { Left = Math.Max(0, region.Left - KeepMargin), Top = Math.Max(0, region.Top - KeepMargin), Right = Math.Min(width, region.Right + KeepMargin), Bottom = Math.Min(height, region.Bottom + KeepMargin) };
        if (!Contains(kept, wanted)) { Keep(texture, wanted); return true; }
        kept = wanted;   // still valid inside what was kept
        Keep(texture, kept);
        return Touches(region);
    }
    // Whether an update concerns the kept area at all; most do not.
    static bool Concerns(ref FrameInfo info, Rect region)
    {
        if (!haveShadow || region.Right <= region.Left) return true;
        Rect wanted = new Rect { Left = Math.Max(0, region.Left - KeepMargin), Top = Math.Max(0, region.Top - KeepMargin), Right = Math.Min(width, region.Right + KeepMargin), Bottom = Math.Min(height, region.Bottom + KeepMargin) };
        if (!Contains(kept, wanted)) return true;
        ReadChanges(ref info);
        return Touches(wanted);
    }

    // ——— Sending the region ———
    // The island redrawing over the region makes Windows report the area as
    // changed even though the picture without the island is the same, which
    // would loop: frame, redraw, frame. So a region whose pixels did not
    // change since the last frame sent is not sent again.
    static Stream stdout; static byte[] buffer = new byte[0], previous = new byte[0]; static int sequence, previousLength; static Rect previousRect;
    static bool Send(Rect r)
    {
        int w = r.Right - r.Left, h = r.Bottom - r.Top;
        if (w <= 0 || h <= 0) return false;
        if (w != stagingW || h != stagingH) {
            Release(ref staging);
            TextureDesc t = new TextureDesc { Width = (uint)w, Height = (uint)h, MipLevels = 1, ArraySize = 1, Format = FormatBgra, SampleCount = 1, Usage = UsageStaging, CpuAccessFlags = CpuRead };
            Check(Fn<CreateTextureFn>(device, 5)(device, ref t, IntPtr.Zero, out staging), "CreateTexture2D staging");
            stagingW = w; stagingH = h;
        }
        Box box = new Box { Left = (uint)r.Left, Top = (uint)r.Top, Front = 0, Right = (uint)r.Right, Bottom = (uint)r.Bottom, Back = 1 };
        Fn<CopyRegionFn>(context, 46)(context, staging, 0, 0, 0, 0, shadow, 0, ref box);
        // Regions are halved unless tiny: on a 2x display that is one texel per
        // DIP, a quarter of the bytes, and the frost hides the difference.
        int step = (long)w * h > 60000 ? 2 : 1, ow = w / step, oh = h / step, length = 32 + ow * oh * 4;
        if (buffer.Length < length) buffer = new byte[length];
        Mapped mapped; Check(Fn<MapFn>(context, 14)(context, staging, 0, MapRead, 0, out mapped), "Map");
        try {
            fixed (byte* outBase = buffer) {
                int* header = (int*)outBase;
                header[0] = 0x44425850; header[1] = ++sequence; header[2] = r.Left; header[3] = r.Top; header[4] = w; header[5] = h; header[6] = step; header[7] = 0;
                byte* source = (byte*)mapped.Data, target = outBase + 32;
                if (step == 1) {
                    for (int y = 0; y < h; y++) Buffer.MemoryCopy(source + (long)y * mapped.RowPitch, target + (long)y * w * 4, w * 4, w * 4);
                } else {
                    for (int y = 0; y < oh; y++) {
                        byte* a = source + (long)(y * 2) * mapped.RowPitch, b = a + mapped.RowPitch, o = target + (long)y * ow * 4;
                        for (int x = 0; x < ow; x++, a += 8, b += 8, o += 4) {
                            o[0] = (byte)((a[0] + a[4] + b[0] + b[4] + 2) >> 2); o[1] = (byte)((a[1] + a[5] + b[1] + b[5] + 2) >> 2);
                            o[2] = (byte)((a[2] + a[6] + b[2] + b[6] + 2) >> 2); o[3] = 255;
                        }
                    }
                }
            }
        } finally { Fn<UnmapFn>(context, 15)(context, staging, 0); }
        bool same = length == previousLength && r.Left == previousRect.Left && r.Top == previousRect.Top && r.Right == previousRect.Right && r.Bottom == previousRect.Bottom;
        if (same) fixed (byte* a = buffer, b = previous) same = memcmp(a + 32, b + 32, (UIntPtr)(length - 32)) == 0;
        if (same) { sequence--; return false; }
        if (previous.Length < length) previous = new byte[length];
        Buffer.BlockCopy(buffer, 0, previous, 0, length); previousLength = length; previousRect = r;
        stdout.Write(buffer, 0, length); stdout.Flush();
        return true;
    }

    static int Main(string[] args)
    {
        int px = 0, py = 0;
        for (int i = 0; i + 1 < args.Length; i++) {
            if (args[i] == "--x") int.TryParse(args[i + 1], out px);
            if (args[i] == "--y") int.TryParse(args[i + 1], out py);
        }
        try { Open(px, py); }
        catch (Exception e) { Console.Error.WriteLine("open: " + e.Message); return 2; }
        stdout = Console.OpenStandardOutput();
        Thread reader = new Thread(ReadCommands); reader.IsBackground = true; reader.Start();
        Stopwatch clock = Stopwatch.StartNew(); long lastSent = -100000, lastAcquired = 0; bool pending = false;
        try {
            while (true) {
                Rect region; bool moved; int fps;
                lock (gate) {
                    if (quit) return 0;
                    region = new Rect { Left = Math.Max(0, rx), Top = Math.Max(0, ry), Right = Math.Min(width, rx + rw), Bottom = Math.Min(height, ry + rh) };
                    moved = regionChanged; fps = rate;
                    if (!regionSet) { region = new Rect(); moved = false; }
                }
                long interval = 1000 / fps, wait = pending || moved ? Math.Max(0, interval - (clock.ElapsedMilliseconds - lastSent)) : 100;
                FrameInfo info; IntPtr resource;
                int hr = Fn<AcquireFn>(duplication, 8)(duplication, (uint)wait, out info, out resource);
                if (hr == AccessLost || hr == AccessDenied) { Thread.Sleep(hr == AccessDenied ? 500 : 50); try { Duplicate(); } catch (Exception e) { Console.Error.WriteLine("reopen: " + e.Message); Thread.Sleep(500); } continue; }
                if (hr != WaitTimeout) {
                    Check(hr, "AcquireNextFrame");
                    try {
                        if (info.LastPresentTime != 0 && info.AccumulatedFrames > 0 && Concerns(ref info, region)) {
                            IntPtr texture = Query(resource, TextureId);
                            try { if (Absorb(texture, ref info, region)) pending = true; } finally { Release(ref texture); }
                        }
                    } finally { Release(ref resource); Fn<ReleaseFrameFn>(duplication, 14)(duplication); }
                    // Updates elsewhere on the screen (a video, a scrolling page)
                    // arrive up to the refresh rate; take at most `rate` a second
                    // and let Windows merge the rest meanwhile.
                    long rest = interval - (clock.ElapsedMilliseconds - lastAcquired);
                    lastAcquired = clock.ElapsedMilliseconds;
                    if (rest > 0 && !moved) Thread.Sleep((int)rest);
                }
                // A region that left the kept area waits for the next update.
                if (moved && haveShadow && !Contains(kept, region)) { pending = true; moved = false; }
                if ((pending || moved) && haveShadow && region.Right > region.Left && Contains(kept, region) && clock.ElapsedMilliseconds - lastSent >= interval) {
                    lock (gate) regionChanged = false;
                    if (Send(region)) lastSent = clock.ElapsedMilliseconds;
                    pending = false;
                }
            }
        } catch (IOException) { return 0; }
        catch (Exception e) { Console.Error.WriteLine("run: " + e.Message); return 1; }
    }
}
