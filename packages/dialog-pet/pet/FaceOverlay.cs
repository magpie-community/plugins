using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.IO.Pipes;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using System.Windows.Automation;

static class Program
{
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    [STAThread]
    static void Main()
    {
        bool created;
        using (var mutex = new Mutex(true, "Local\\AlmaDialogPet", out created))
        {
            if (!created) return;               // single instance
            try { if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) SetProcessDPIAware(); }
            catch { SetProcessDPIAware(); }
            Application.EnableVisualStyles();
            Application.Run(new PetForm());
        }
    }
}

// Dialog pet: a chibi-at-laptop sprite sitting on the bottom-right corner of Alma's composer.
// Command channel: a named pipe (\\.\pipe\alma-dialog-pet) — ordered, atomic, connection = alive.
// State: one Mode (Idle/Working/Fx/Dance); one Render() computes the frame and presents it.
// Position: pixel offsets from the window's right/bottom edges, scaled by DPI.
class PetForm : Form
{
    enum Mode { Idle, Working, Fx, Dance }

    [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; }
    [StructLayout(LayoutKind.Sequential)] struct POINT { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] struct SIZE { public int CX, CY; }
    [StructLayout(LayoutKind.Sequential, Pack = 1)] struct BLENDFUNCTION { public byte BlendOp, BlendFlags, SourceConstantAlpha, AlphaFormat; }
    [StructLayout(LayoutKind.Sequential)] struct BITMAPINFOHEADER { public uint biSize; public int biWidth, biHeight; public ushort biPlanes, biBitCount; public uint biCompression, biSizeImage; public int biXPelsPerMeter, biYPelsPerMeter; public uint biClrUsed, biClrImportant; }
    [StructLayout(LayoutKind.Sequential)] struct BITMAPINFO { public BITMAPINFOHEADER bmiHeader; public uint bmiColors; }
    delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern IntPtr SetCapture(IntPtr h);
    [DllImport("user32.dll")] static extern bool ReleaseCapture();
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder sb, int max);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);
    [DllImport("user32.dll")] static extern uint GetDpiForSystem();
    [DllImport("user32.dll", SetLastError = true)] static extern bool UpdateLayeredWindow(IntPtr hwnd, IntPtr hdcDst, ref POINT pptDst, ref SIZE psize, IntPtr hdcSrc, ref POINT pptSrc, int crKey, ref BLENDFUNCTION pblend, int dwFlags);
    [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr hwnd);
    [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr hwnd, IntPtr hdc);
    [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr hdc);
    [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr hdc);
    [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr hdc, IntPtr obj);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);
    [DllImport("gdi32.dll")] static extern IntPtr CreateDIBSection(IntPtr hdc, ref BITMAPINFO bmi, uint usage, out IntPtr ppvBits, IntPtr hSection, uint offset);

    const int WS_EX_LAYERED = 0x80000, WS_EX_TOOLWINDOW = 0x80, WS_EX_NOACTIVATE = 0x08000000;
    const int WM_NCHITTEST = 0x84, WM_MOUSEMOVE = 0x200, WM_LBUTTONDOWN = 0x201, WM_LBUTTONUP = 0x202, WM_LBUTTONDBLCLK = 0x203, WM_CAPTURECHANGED = 0x215;
    const int HTTRANSPARENT = -1, HTCLIENT = 1, ULW_ALPHA = 2, DIB_RGB_COLORS = 0;
    const string PipeName = "alma-dialog-pet";
    const string AlmaSuffix = "\u2014 Alma";
    const long LogMaxBytes = 100000;

    // Frames (1-based in comments). 19 = eyes-closed happy; 21-26 = wide-eyed + sweat drop;
    // 9/15/16/29 = yellow "!" by the hand; 11-18/27-32 = typing.
    static readonly int[] FxClick = { 20, 21, 22, 18, 19, 18 };          // surprised -> happy
    static readonly int[] FxHappy = { 18, 18, 18, 19, 18 };             // eyes-closed smile
    static readonly int[] FxSurprise = { 20, 21, 22, 23, 24, 25, 20 };  // wide-eyed + drop
    static readonly int[] FxThink = { 14, 15, 16, 15, 14, 10, 14 };     // typing + yellow "idea" sparks (0-based 14/15/16 carry sparks)
    static readonly int[] FxCelebrate = { 18, 19, 8, 9, 18, 19, 14, 15, 18 }; // smile frames interleaved with spark frames (differs from happy)

    // Corner names are kept ONLY here, not in the JS. Positions are computed from the
    // composer's real bounding rectangle (UI Automation), not from the window size.
    static readonly string[] CornerNames = { "top-right", "top-left", "bottom-right", "bottom-left", "center" };
    const int DefInset = 24, DefGap = -2;   // distance from composer right edge / gap above composer top
    const int FallbackRight = 111, FallbackBottom = 115;   // window-relative spot, used only while UIA finds no composer

    IntPtr[] frameBits;                      // DIB section handles (premultiplied BGRA)
    bool[][,] frameMasks;                    // per-frame alpha hit mask
    readonly System.Windows.Forms.Timer poll = new System.Windows.Forms.Timer(), anim = new System.Windows.Forms.Timer();
    readonly string dir, posFile, logFile, workingPrefix;
    readonly bool debug;                     // ALMA_PET_DEBUG=1 -> state transitions go to pet-error.log
    readonly int petPx;

    int rightInset = DefInset, topGap = DefGap;         // relative to the composer rect
    double compL, compT, compR, compB;                 // composer bounding rectangle
    bool haveComposer;
    AutomationElement composerEl;            // cached composer element: re-read its rect each tick, re-search only when stale
    DateTime nextComposerSearch = DateTime.MinValue;
    long lastFindMs;
    int perfLogs;
    string dbgKey;
    int px, py, dragX, dragY, almX, almY, almW, almH, lastPx = int.MinValue, lastPy = int.MinValue;
    int frame = 0, lastFrame = -1, fxIdx;    // frame starts at 0 so the very first Render() draws something
    int[] fx = FxClick;
    Mode mode = Mode.Idle;
    bool shown, dragging, dragMoved, cmdHidden, working;
    IntPtr enumBest, enumFg;
    string enumBestTitle;

    public PetForm()
    {
        dir = AppDomain.CurrentDomain.BaseDirectory;
        posFile = Path.Combine(dir, "pet-pos.txt");
        logFile = Path.Combine(dir, "pet-error.log");
        workingPrefix = Environment.GetEnvironmentVariable("ALMA_PET_WORKING_PREFIX") ?? "\u8FDB\u884C\u4E2D";
        debug = Environment.GetEnvironmentVariable("ALMA_PET_DEBUG") == "1";

        int sysDpi = 96;
        try { sysDpi = (int)GetDpiForSystem(); } catch { }
        petPx = Math.Max(48, Math.Min(160, (int)Math.Round(72 * sysDpi / 96.0)));

        LoadPos();
        EnsureFrames();
        LoadFrames();

        FormBorderStyle = FormBorderStyle.None;
        SetStyle(ControlStyles.StandardClick | ControlStyles.StandardDoubleClick, true);
        ShowInTaskbar = false;
        TopMost = true;
        StartPosition = FormStartPosition.Manual;
        Location = new Point(-3000, -3000);
        Size = new Size(petPx, petPx);
        Text = "alma-face-overlay";
        CreateHandle();

        poll.Interval = 300; poll.Tick += Poll_Tick; poll.Start();
        anim.Interval = 90; anim.Tick += Anim_Tick; anim.Start();
        new Thread(PipeLoop) { IsBackground = true }.Start();
    }

    protected override CreateParams CreateParams
    {
        get { CreateParams cp = base.CreateParams; cp.ExStyle |= WS_EX_LAYERED | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW; return cp; }
    }

    protected override void OnFormClosed(FormClosedEventArgs e)
    {
        for (int i = 0; i < frameBits.Length; i++) if (frameBits[i] != IntPtr.Zero) DeleteObject(frameBits[i]);
        base.OnFormClosed(e);
    }

    // ---- setup ---------------------------------------------------------------------------------

    // First run on a machine: pull the 768x384 sprite out of the user's own Alma install
    // and split it into 32 frames. Keeps Alma's built-in art out of the distributed package.
    void EnsureFrames()
    {
        try
        {
            string framesDir = Path.Combine(dir, "frames");
            if (Directory.Exists(framesDir) && Directory.GetFiles(framesDir, "frame-*.png").Length == 32) return;
            Directory.CreateDirectory(framesDir);

            string wasm = FindAlmaWasm();
            if (wasm == null) { Log("extract: no alma wasm found"); return; }

            byte[] wasmBytes;
            using (FileStream fs = File.OpenRead(wasm))
            using (var gz = new System.IO.Compression.GZipStream(fs, System.IO.Compression.CompressionMode.Decompress))
            using (var ms = new MemoryStream())
            { gz.CopyTo(ms); wasmBytes = ms.ToArray(); }

            byte[] sprite = FindPngBySize(wasmBytes, 768, 384);
            if (sprite == null) { Log("extract: 768x384 sprite not found in " + wasm); return; }

            using (var ms2 = new MemoryStream(sprite))
            using (Image full = Image.FromStream(ms2))
            {
                for (int i = 0; i < 32; i++)
                {
                    Rectangle r = new Rectangle((i % 8) * 96, (i / 8) * 96, 96, 96);
                    using (Bitmap f = new Bitmap(96, 96))
                    {
                        using (Graphics g = Graphics.FromImage(f))
                        { g.Clear(Color.Transparent); g.DrawImage(full, new Rectangle(0, 0, 96, 96), r, GraphicsUnit.Pixel); }
                        f.Save(Path.Combine(framesDir, "frame-" + (i + 1).ToString("00") + ".png"), ImageFormat.Png);
                    }
                }
            }
            Log("extract: wrote 32 frames from " + wasm);
        }
        catch (Exception ex) { Log("extract: " + ex.Message); }
    }

    // Locate the newest alma.<hash>.wasm.gz in a known Alma install.
    string FindAlmaWasm()
    {
        string env = Environment.GetEnvironmentVariable("ALMA_WEB_DIR");
        List<string> roots = new List<string>();
        if (!string.IsNullOrEmpty(env)) roots.Add(env);
        try
        {
            foreach (Process pr in Process.GetProcessesByName("alma-server"))
            {
                try
                {
                    string exe = pr.MainModule.FileName;                     // ...\alma-server\runtime\alma-server.exe
                    roots.Add(Path.GetFullPath(Path.Combine(Path.GetDirectoryName(exe), "..", "resources", "web")));
                }
                catch { }
                try { pr.Dispose(); } catch { }
            }
        }
        catch { }
        foreach (string cand in new[] {
            @"D:\Alma\alma-server\resources\web",
            @"C:\Program Files\Alma\alma-server\resources\web",
            @"C:\Program Files (x86)\Alma\alma-server\resources\web",
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "Alma", "alma-server", "resources", "web") })
            roots.Add(cand);

        string newest = null;
        DateTime newestTime = DateTime.MinValue;
        foreach (string root in roots)
        {
            if (!Directory.Exists(root)) continue;
            try
            {
                foreach (string f in Directory.GetFiles(root, "alma.*.wasm.gz"))
                {
                    DateTime t = File.GetLastWriteTimeUtc(f);
                    if (t > newestTime) { newestTime = t; newest = f; }
                }
            }
            catch { }
        }
        return newest;
    }

    // Scan a byte buffer for embedded PNGs of a given pixel size (PNG signature + IHDR dims).
    static byte[] FindPngBySize(byte[] data, int w, int h)
    {
        byte[] sig = { 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A };
        for (int i = 0; i + 8 <= data.Length; i++)
        {
            int k = 0;
            while (k < 8 && data[i + k] == sig[k]) k++;
            if (k < 8) continue;
            if (i + 24 > data.Length) continue;
            int pw = (data[i + 16] << 24) | (data[i + 17] << 16) | (data[i + 18] << 8) | data[i + 19];
            int ph = (data[i + 20] << 24) | (data[i + 21] << 16) | (data[i + 22] << 8) | data[i + 23];
            if (pw != w || ph != h) continue;
            int end = IndexOf(data, Encoding.ASCII.GetBytes("IEND"), i);
            if (end < 0) continue;
            int len = end + 8 - i;
            if (len > 5000000) continue;
            byte[] png = new byte[len];
            Array.Copy(data, i, png, 0, len);
            return png;
        }
        return null;
    }

    static int IndexOf(byte[] hay, byte[] needle, int from)
    {
        for (int i = from; i + needle.Length <= hay.Length; i++)
        {
            int k = 0;
            while (k < needle.Length && hay[i + k] == needle[k]) k++;
            if (k == needle.Length) return i;
        }
        return -1;
    }

    void LoadPos()
    {
        try
        {
            string[] p = File.ReadAllText(posFile).Trim().Split(',');
            int a, b;
            if (p.Length == 2 && int.TryParse(p[0], out a) && int.TryParse(p[1], out b) &&
                Math.Abs(a) < 2000 && Math.Abs(b) < 2000)
            {
                rightInset = a; topGap = b;
            }
            // old values (0.8475,0.76625 or 111,115) don't parse as small ints -> keep defaults 24,-2
        }
        catch { }
    }

    void SavePos()
    {
        try
        {
            string tmp = posFile + ".tmp";
            File.WriteAllText(tmp, rightInset + "," + topGap);
            if (File.Exists(posFile)) File.Replace(tmp, posFile, null);
            else File.Move(tmp, posFile);
        }
        catch (Exception ex) { Log("SavePos: " + ex.Message); }
    }

    void LoadFrames()
    {
        string[] files = new string[0];
        try { if (Directory.Exists(Path.Combine(dir, "frames"))) files = Directory.GetFiles(Path.Combine(dir, "frames"), "frame-*.png"); }
        catch (Exception ex) { Log("frames: " + ex.Message); }
        Array.Sort(files, StringComparer.Ordinal);
        frameBits = new IntPtr[files.Length];
        frameMasks = new bool[files.Length][,];
        for (int i = 0; i < files.Length; i++)
        {
            try
            {
                using (Image src = Image.FromFile(files[i]))
                using (Bitmap bmp = new Bitmap(petPx, petPx, PixelFormat.Format32bppArgb))
                {
                    using (Graphics g = Graphics.FromImage(bmp))
                    {
                        g.Clear(Color.Transparent);
                        g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                        g.DrawImage(src, new Rectangle(0, 0, petPx, petPx));
                    }
                    BuildFrame(bmp, out frameBits[i], out frameMasks[i]);
                }
            }
            catch (Exception ex) { Log("frame " + files[i] + ": " + ex.Message); }
        }
        if (files.Length != 32) Log("expected 32 frames, loaded " + files.Length);
    }

    // Build a 32bpp top-down DIB with premultiplied BGRA (what UpdateLayeredWindow needs),
    // plus a hit mask. No per-frame GDI allocation at render time.
    void BuildFrame(Bitmap bmp, out IntPtr hbmp, out bool[,] mask)
    {
        mask = new bool[petPx, petPx];
        byte[] bg = new byte[petPx * petPx * 4];
        BitmapData d = bmp.LockBits(new Rectangle(0, 0, petPx, petPx), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
        try
        {
            byte[] row = new byte[Math.Abs(d.Stride)];
            for (int y = 0; y < petPx; y++)
            {
                Marshal.Copy(IntPtr.Add(d.Scan0, y * d.Stride), row, 0, row.Length);
                for (int x = 0; x < petPx; x++)
                {
                    int a = row[x * 4 + 3];
                    int o = (y * petPx + x) * 4;
                    if (a <= 80) continue;                       // fully transparent; RGB stays 0
                    mask[x, y] = true;
                    bg[o] = (byte)(row[x * 4] * a / 255);        // B, premultiplied
                    bg[o + 1] = (byte)(row[x * 4 + 1] * a / 255);
                    bg[o + 2] = (byte)(row[x * 4 + 2] * a / 255);
                    bg[o + 3] = (byte)a;
                }
            }
        }
        finally { bmp.UnlockBits(d); }

        BITMAPINFO bi = new BITMAPINFO();
        bi.bmiHeader.biSize = (uint)Marshal.SizeOf(typeof(BITMAPINFOHEADER));
        bi.bmiHeader.biWidth = petPx;
        bi.bmiHeader.biHeight = -petPx;                          // top-down
        bi.bmiHeader.biPlanes = 1;
        bi.bmiHeader.biBitCount = 32;
        bi.bmiHeader.biCompression = 0;
        IntPtr screenDc = GetDC(IntPtr.Zero);
        IntPtr bits;
        hbmp = CreateDIBSection(screenDc, ref bi, DIB_RGB_COLORS, out bits, IntPtr.Zero, 0);
        ReleaseDC(IntPtr.Zero, screenDc);
        if (hbmp == IntPtr.Zero || bits == IntPtr.Zero) return;
        Marshal.Copy(bg, 0, bits, bg.Length);
    }

    // ---- named-pipe command channel -------------------------------------------------------------

    static NamedPipeServerStream NewPipe()
    {
        return new NamedPipeServerStream(PipeName, PipeDirection.In, 8, PipeTransmissionMode.Byte, PipeOptions.None);
    }

    void PipeLoop()
    {
        NamedPipeServerStream srv = null;
        while (true)
        {
            try
            {
                if (srv == null) srv = NewPipe();
                srv.WaitForConnection();
                NamedPipeServerStream cur = srv;
                srv = NewPipe();                     // a listener is always up while we read this client (no connect gap)
                using (cur)
                using (var sr = new StreamReader(cur, Encoding.UTF8))
                {
                    string line;
                    while ((line = sr.ReadLine()) != null)
                    {
                        string cmd = line.Trim();
                        if (cmd.Length > 0)
                        {
                            string c = cmd;
                            BeginInvoke(new Action(() => RunCommand(c)));
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                Log("pipe: " + ex.Message);
                if (srv != null) { try { srv.Dispose(); } catch { } srv = null; }
                Thread.Sleep(150);
            }
        }
    }

    void RunCommand(string cmd)
    {
        if (cmd.StartsWith("react:"))
        {
            switch (cmd.Substring(6))
            {
                case "happy": PlayFx(FxHappy); break;
                case "surprise": PlayFx(FxSurprise); break;
                case "think": PlayFx(FxThink); break;
                case "celebrate": PlayFx(FxCelebrate); break;
                default: PlayFx(FxClick); break;
            }
        }
        else if (cmd == "dance") { if (EnsureShown()) StartDance(); }
        else if (cmd == "hide") { cmdHidden = true; if (shown) HidePet(); }
        else if (cmd == "show") { cmdHidden = false; SyncVisibility(); }   // evaluate now, so a react right after finds the pet shown
        else if (cmd == "reset") { rightInset = DefInset; topGap = DefGap; SavePos(); }
        else if (cmd.StartsWith("move:"))
        {
            string name = cmd.Substring(5);
            int idx = Array.IndexOf(CornerNames, name);
            if (idx >= 0 && haveComposer)
            {
                double s = CurrentScale();
                double ins = DefInset * s, gap = -DefGap * s;   // DefGap < 0: the pet's bottom sits |DefGap| px above the composer top
                double tx, ty;
                switch (idx)
                {
                    case 0: tx = compR - ins - petPx; ty = compT - gap - petPx; break;
                    case 1: tx = compL + ins; ty = compT - gap - petPx; break;
                    case 2: tx = compR - ins - petPx; ty = compB - petPx + gap; break;
                    case 3: tx = compL + ins; ty = compB - petPx + gap; break;
                    default: tx = compL + (compR - compL - petPx) / 2; ty = compT + (compB - compT - petPx) / 2; break;
                }
                rightInset = (int)Math.Round((compR - (tx + petPx)) / s);
                topGap = (int)Math.Round((ty + petPx - compT) / s);
                SavePos();
            }
            else Log("move ignored: corner=" + name + " composer=" + haveComposer);
        }
        Dbg(cmd);
    }

    // ---- mode machine ----------------------------------------------------------------------------

    void PlayFx(int[] frames)
    {
        if (frames == null || frames.Length == 0 || frames[0] >= frameBits.Length) return;
        if (!EnsureShown()) return;               // hidden: drop it (a reaction to an invisible pet is meaningless)
        fx = frames; fxIdx = 0; mode = Mode.Fx; frame = frames[0];
        Render();
    }

    void StartDance()
    {
        mode = Mode.Dance; frame = 0; Render();
    }

    void HidePet()
    {
        if (dragging) { dragging = false; if (dragMoved) SavePosFromPixels(); ReleaseCapture(); }
        Hide();
        shown = false;
        mode = Mode.Idle; frame = 0; fxIdx = 0;
        lastFrame = -1;                              // force a fresh Present on next show
    }

    void Anim_Tick(object sender, EventArgs e)
    {
        if (!shown || frameBits.Length == 0) return;
        switch (mode)
        {
            case Mode.Working:
                frame = (frame + 1) % frameBits.Length;
                break;
            case Mode.Fx:
                fxIdx++;
                if (fxIdx >= fx.Length) { fxIdx = 0; mode = working ? Mode.Working : Mode.Idle; frame = 0; }
                else frame = fx[fxIdx];
                break;
            case Mode.Dance:
                frame++;
                if (frame >= frameBits.Length) { mode = working ? Mode.Working : Mode.Idle; frame = 0; }
                break;
            default:
                return;                              // Idle: keep frame 0, no Present
        }
        Render();
    }

    void Render()
    {
        if (shown && frame >= 0 && (lastFrame != frame || lastPx != px || lastPy != py)) Present(frame);
    }

    void Present(int idx)
    {
        if (idx < 0 || idx >= frameBits.Length || frameBits[idx] == IntPtr.Zero) return;
        IntPtr screenDc = GetDC(IntPtr.Zero);
        if (screenDc == IntPtr.Zero) return;
        IntPtr memDc = CreateCompatibleDC(screenDc);
        if (memDc == IntPtr.Zero) { ReleaseDC(IntPtr.Zero, screenDc); return; }
        IntPtr old = SelectObject(memDc, frameBits[idx]);
        POINT dst = new POINT { X = px, Y = py };
        SIZE sz = new SIZE { CX = petPx, CY = petPx };
        POINT src = new POINT { X = 0, Y = 0 };
        BLENDFUNCTION bf = new BLENDFUNCTION { BlendOp = 0, BlendFlags = 0, SourceConstantAlpha = 255, AlphaFormat = 1 };
        UpdateLayeredWindow(Handle, screenDc, ref dst, ref sz, memDc, ref src, 0, ref bf, ULW_ALPHA);
        SelectObject(memDc, old);
        DeleteDC(memDc);
        ReleaseDC(IntPtr.Zero, screenDc);
        lastFrame = idx; lastPx = px; lastPy = py;
    }

    // ---- interaction ---------------------------------------------------------------------------

    bool Hit(int x, int y)
    {
        int fi = (frame >= 0 && frame < frameMasks.Length) ? frame : 0;
        return x >= 0 && x < petPx && y >= 0 && y < petPx && frameMasks.Length > 0 &&
               frameMasks[fi] != null && frameMasks[fi][x, y];
    }

    protected override void WndProc(ref Message m)
    {
        long lp = m.LParam.ToInt64();
        if (m.Msg == WM_NCHITTEST)
        {
            int x = (short)(lp & 0xffff) - px, y = (short)((lp >> 16) & 0xffff) - py;
            m.Result = (IntPtr)(Hit(x, y) ? HTCLIENT : HTTRANSPARENT);
            return;
        }
        if (m.Msg == WM_LBUTTONDOWN)
        {
            dragX = Cursor.Position.X - px; dragY = Cursor.Position.Y - py;
            dragging = true; dragMoved = false;
            SetCapture(Handle);
            return;                                   // click reaction fires on UP, not on DOWN
        }
        if (m.Msg == WM_LBUTTONUP)
        {
            if (dragging)
            {
                dragging = false; ReleaseCapture();
                if (dragMoved) SavePosFromPixels(); else PlayFx(FxClick);
            }
            return;
        }
        if (m.Msg == WM_CAPTURECHANGED)
        {
            if (dragging) { dragging = false; if (dragMoved) SavePosFromPixels(); }
            base.WndProc(ref m);
            return;
        }
        if (m.Msg == WM_LBUTTONDBLCLK)
        {
            if (shown) StartDance();
            return;
        }
        if (m.Msg == WM_MOUSEMOVE)
        {
            if (!shown) return;
            if (dragging)
            {
                int nx = Cursor.Position.X - dragX, ny = Cursor.Position.Y - dragY;
                if (!dragMoved && (Math.Abs(nx - px) > 2 || Math.Abs(ny - py) > 2)) dragMoved = true;
                px = nx; py = ny;
                Render();
            }
            else
            {
                int x = (short)(lp & 0xffff), y = (short)((lp >> 16) & 0xffff);
                Cursor = Hit(x, y) ? Cursors.Hand : Cursors.Default;
            }
            return;
        }
        base.WndProc(ref m);
    }

    void SavePosFromPixels()
    {
        if (almW <= 0 || almH <= 0) return;
        double scale = CurrentScale();
        if (!haveComposer) return;
        rightInset = (int)Math.Round((compR - (px + petPx)) / scale);
        topGap = (int)Math.Round((py + petPx - compT) / scale);
        SavePos();
    }

    double CurrentScale()
    {
        try { return Math.Max(0.5, Math.Min(3.0, GetDpiForWindow(enumBest) / 96.0)); }
        catch { return 1.0; }
    }

    // ---- window + polling -----------------------------------------------------------------------

    bool EnumAlmaWindow(IntPtr h, IntPtr l)
    {
        if (!IsWindowVisible(h)) return true;
        var sb = new StringBuilder(512);
        GetWindowText(h, sb, sb.Capacity);
        string t = sb.ToString();
        if (!(t == "Alma" || t.EndsWith(AlmaSuffix))) return true;
        uint pid;
        GetWindowThreadProcessId(h, out pid);
        try { using (Process pr = Process.GetProcessById((int)pid)) { if (pr.ProcessName != "Alma") return true; } }
        catch { return true; }
        if (h == enumFg) { enumBest = h; enumBestTitle = t; return false; }
        if (enumBest == IntPtr.Zero) { enumBest = h; enumBestTitle = t; }
        return true;
    }

    void Poll_Tick(object sender, EventArgs e) { SyncVisibility(); }

    bool EnsureShown()
    {
        if (!shown) SyncVisibility();
        return shown;
    }

    // Re-evaluate Alma window / foreground / working state, position and visibility.
    // Runs every poll tick and, on demand, from "show" / react / dance - so none of them needs a "pending" queue.
    void SyncVisibility()
    {
        try
        {
            enumBest = IntPtr.Zero; enumBestTitle = null; enumFg = GetForegroundWindow();
            try { EnumWindows(EnumAlmaWindow, IntPtr.Zero); } catch { }

            bool foreground = false;
            working = false;
            if (enumBest != IntPtr.Zero)
            {
                working = (enumBestTitle ?? "").StartsWith(workingPrefix);
                foreground = !IsIconic(enumBest) && GetForegroundWindow() == enumBest;
            }

            if (foreground && !cmdHidden)
            {
                RECT r;
                if (!GetWindowRect(enumBest, out r) || r.R <= r.L || r.B <= r.T) return;
                almX = r.L; almY = r.T; almW = r.R - r.L; almH = r.B - r.T;
                double scale = CurrentScale();
                FindComposer();
                if (!dragging)
                {
                    if (haveComposer)
                    {
                        px = (int)Math.Round(compR - rightInset * scale - petPx);
                        py = (int)Math.Round(compT + topGap * scale - petPx);
                    }
                    else   // fallback: window-relative, only while UIA finds no composer
                    {
                        px = almX + almW - (int)Math.Round(FallbackRight * scale) - petPx;
                        py = almY + almH - (int)Math.Round(FallbackBottom * scale) - petPx;
                    }
                }
                if (!shown) { TopMost = true; Show(); shown = true; }
                if (mode == Mode.Idle && working) { mode = Mode.Working; frame = 0; }
                else if (mode == Mode.Working && !working) { mode = Mode.Idle; frame = 0; }
                Render();
            }
            else if (shown)
            {
                HidePet();
            }
            Dbg("poll");
        }
        catch (Exception ex) { Log("SyncVisibility: " + ex.Message); }
    }

    // Composer rectangle via UI Automation. Fast path: re-read the cached element's rect (cheap, every tick).
    // Slow path (FindAll over the whole tree, on the UI thread) only when the cache is empty/stale, and it is
    // throttled to once per 3 s after a miss so a failing lookup can never run every tick.
    bool ReadComposerRect(AutomationElement el)
    {
        var r = el.Current.BoundingRectangle;       // throws if the element is gone
        if (r.IsEmpty || r.Width <= 200 || r.Height <= 20 || r.Top < almY || r.Bottom > almY + almH) return false;
        compL = r.Left; compT = r.Top; compR = r.Right; compB = r.Bottom;
        return true;
    }

    void FindComposer()
    {
        if (composerEl != null)
        {
            try { if (ReadComposerRect(composerEl)) { haveComposer = true; return; } }
            catch { }
            composerEl = null;
        }
        haveComposer = false;
        if (DateTime.UtcNow < nextComposerSearch) return;

        Stopwatch sw = Stopwatch.StartNew();
        try
        {
            AutomationElement win = AutomationElement.FromHandle(enumBest);
            var cond = new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit);
            AutomationElementCollection edits = win.FindAll(TreeScope.Descendants, cond);
            double best = 0;
            AutomationElement bestEl = null;
            foreach (AutomationElement el in edits)
            {
                try
                {
                    var r = el.Current.BoundingRectangle;
                    if (r.Width > 200 && r.Height > 20 && r.Top >= almY && r.Bottom <= almY + almH && r.Width > best)
                    { best = r.Width; bestEl = el; }
                }
                catch { }
            }
            if (bestEl != null && ReadComposerRect(bestEl)) { composerEl = bestEl; haveComposer = true; }
        }
        catch { }
        sw.Stop();
        lastFindMs = sw.ElapsedMilliseconds;
        nextComposerSearch = DateTime.UtcNow.AddMilliseconds(haveComposer ? 0 : 3000);
        if (lastFindMs > 100 && perfLogs < 20) { perfLogs++; Log("FindComposer " + lastFindMs + "ms found=" + haveComposer); }
    }

    // ALMA_PET_DEBUG=1: log state transitions (and the state right after every command) to pet-error.log.
    void Dbg(string why)
    {
        if (!debug) return;
        string key = mode + "|" + shown + "|" + working + "|" + haveComposer + "|" + cmdHidden;
        if (why == "poll" && key == dbgKey) return;
        dbgKey = key;
        Log("[dbg] " + why + " mode=" + mode + " frame=" + frame + " shown=" + shown + " working=" + working +
            " composer=" + haveComposer + " findMs=" + lastFindMs + " cmdHidden=" + cmdHidden);
    }

    void Log(string msg)
    {
        try
        {
            var fi = new FileInfo(logFile);
            if (fi.Exists && fi.Length > LogMaxBytes) File.Delete(logFile);
            File.AppendAllText(logFile, DateTime.Now.ToString("s") + " " + msg + Environment.NewLine);
        }
        catch { }
    }
}
