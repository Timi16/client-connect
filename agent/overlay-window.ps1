# Client Connect remote-maintenance overlay.
#
# Two cooperating WinForms/GDI top-level windows in the signed-in user's desktop:
#   1. a full-screen VISUAL notice window, capture-excluded and click-through
#      across processes using WS_EX_LAYERED | WS_EX_TRANSPARENT;
#   2. a small separate INTERACTIVE End button window, capture-excluded and
#      non-layered so only the button itself receives mouse input.
#
# Why two windows: WM_NCHITTEST/HTTRANSPARENT only forwards mouse input to
# windows in the same thread, so it cannot provide cross-process click-through
# for MeshAgent's injected clicks. A layered window with WS_EX_TRANSPARENT is
# excluded from hit-testing for every process. The button must stay a real
# non-layered top-level window so the local user can click it.
#
# WinForms/GDI is used instead of WPF on purpose: WPF's transparent/layered
# HwndTarget uses UpdateLayeredWindow, which conflicts with
# SetWindowDisplayAffinity. This overlay keeps AllowsTransparency off (classic
# SetLayeredWindowAttributes alpha 255) and calls SetWindowDisplayAffinity
# AFTER the windows are shown, then verifies GetWindowDisplayAffinity returns
# WDA_EXCLUDEFROMCAPTURE and re-applies/verifies on every watchdog tick.
#
# The visual window's layered + WDA_EXCLUDEFROMCAPTURE combination is checked
# after first paint with a GDI BitBlt screen probe matching MeshAgent's capture
# path (SRCCOPY and SRCCOPY|CAPTUREBLT). If the probe sees the overlay's marker
# pixels, or display affinity cannot be applied/verified, both windows close
# and the ready file is never written; the agent then stops confirming the
# session heartbeat and the server ends the remote session. The probe is a
# safety check, not a substitute for the real Windows verification checklist in
# docs/remote-maintenance-overlay.md.

param(
    [int]$ParentPid = 0,
    [string]$LeasePath = (Join-Path $env:ProgramData "ClientConnect\overlay-lease"),
    [string]$EndRequestPath = (Join-Path $env:ProgramData "ClientConnect\overlay-end-request"),
    [string]$ReadyPath = (Join-Path $env:ProgramData "ClientConnect\overlay-ready"),
    [string]$LogPath = (Join-Path $env:ProgramData "ClientConnect\overlay.log")
)

$ErrorActionPreference = "Stop"

function Write-Prelog([string]$Message) {
    try {
        $dir = [System.IO.Path]::GetDirectoryName($LogPath)
        if ($dir -and -not [System.IO.Directory]::Exists($dir)) {
            [void][System.IO.Directory]::CreateDirectory($dir)
        }
        $line = "$(Get-Date -Format o) [overlay-ps] $Message`r`n"
        [System.IO.File]::AppendAllText($LogPath, $line, (New-Object System.Text.UTF8Encoding($false)))
    } catch {
        # Pre-logging must never stop the overlay.
    }
}

try {
    $build = 0
    try {
        $build = [int](Get-ItemProperty -LiteralPath "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion" -Name CurrentBuildNumber -ErrorAction Stop).CurrentBuildNumber
    } catch {
        $build = [Environment]::OSVersion.Version.Build
    }
    if ($build -lt 19041) {
        Write-Prelog "Windows build $build does not support WDA_EXCLUDEFROMCAPTURE; refusing to show an overlay that could be captured."
        exit 2
    }

    try {
        Add-Type -AssemblyName System.Windows.Forms
        Add-Type -AssemblyName System.Drawing
    } catch {
        Write-Prelog "could not load System.Windows.Forms/System.Drawing: $($_.Exception.Message)"
        exit 1
    }

    $overlayCode = @'
using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

namespace ClientConnectOverlay
{
    internal static class Native
    {
        public const uint WDA_EXCLUDEFROMCAPTURE = 0x00000011;
        public const uint LWA_ALPHA = 0x00000002;
        public const int WS_EX_TRANSPARENT = 0x00000020;
        public const int WS_EX_TOOLWINDOW = 0x00000080;
        public const int WS_EX_LAYERED = 0x00080000;
        public const int WS_EX_APPWINDOW = 0x00040000;
        public const int WS_EX_NOACTIVATE = 0x08000000;
        public const int SWP_NOSIZE = 0x0001;
        public const int SWP_NOMOVE = 0x0002;
        public const int SWP_NOACTIVATE = 0x0010;
        public const int SWP_SHOWWINDOW = 0x0040;
        public const int SM_XVIRTUALSCREEN = 76;
        public const int SM_YVIRTUALSCREEN = 77;
        public const int SM_CXVIRTUALSCREEN = 78;
        public const int SM_CYVIRTUALSCREEN = 79;
        public const uint SPI_GETWORKAREA = 0x0030;
        public const uint SRCCOPY = 0x00CC0020;
        public const uint CAPTUREBLT = 0x40000000;
        public const int WM_MOUSEACTIVATE = 0x0021;
        public const int MA_NOACTIVATE = 3;

        public static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);
        public static readonly IntPtr DpiAwarenessContextPerMonitorAwareV2 = new IntPtr(-4);

        [StructLayout(LayoutKind.Sequential)]
        public struct RECT
        {
            public int Left;
            public int Top;
            public int Right;
            public int Bottom;
        }

        [DllImport("dwmapi.dll")]
        public static extern int DwmIsCompositionEnabled(out bool pfEnabled);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);

        [DllImport("user32.dll")]
        public static extern bool SetProcessDPIAware();

        [DllImport("user32.dll")]
        public static extern uint GetDpiForSystem();

        [DllImport("user32.dll")]
        public static extern int GetSystemMetrics(int nIndex);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool SetWindowDisplayAffinity(IntPtr hWnd, uint dwAffinity);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool GetWindowDisplayAffinity(IntPtr hWnd, out uint pdwAffinity);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool SetLayeredWindowAttributes(IntPtr hwnd, uint crKey, byte bAlpha, uint dwFlags);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool SystemParametersInfo(uint uiAction, uint uiParam, ref RECT pvParam, uint fWinIni);

        [DllImport("user32.dll")]
        public static extern IntPtr GetDC(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);

        [DllImport("gdi32.dll")]
        public static extern IntPtr CreateCompatibleDC(IntPtr hdc);

        [DllImport("gdi32.dll")]
        public static extern IntPtr CreateCompatibleBitmap(IntPtr hdc, int nWidth, int nHeight);

        [DllImport("gdi32.dll")]
        public static extern IntPtr SelectObject(IntPtr hdc, IntPtr hObject);

        [DllImport("gdi32.dll", SetLastError = true)]
        public static extern bool BitBlt(IntPtr hdcDest, int nXDest, int nYDest, int nWidth, int nHeight, IntPtr hdcSrc, int nXSrc, int nYSrc, uint dwRop);

        [DllImport("gdi32.dll")]
        public static extern uint GetPixel(IntPtr hdc, int nXPos, int nYPos);

        [DllImport("gdi32.dll")]
        public static extern bool DeleteObject(IntPtr hObject);

        [DllImport("gdi32.dll")]
        public static extern bool DeleteDC(IntPtr hdc);

        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        public static extern bool MoveFileEx(string lpExistingFileName, string lpNewFileName, uint dwFlags);
    }

    internal static class OverlayLog
    {
        private static readonly object Gate = new object();
        private static readonly UTF8Encoding Utf8 = new UTF8Encoding(false);
        private static readonly int ProcessId = Process.GetCurrentProcess().Id;
        private static string logPath = "";

        public static void Init(string path)
        {
            logPath = path ?? "";
        }

        public static void Write(string message)
        {
            try
            {
                string line = DateTime.UtcNow.ToString("o", CultureInfo.InvariantCulture) + " [overlay " + ProcessId + "] " + message;
                lock (Gate)
                {
                    if (!string.IsNullOrEmpty(logPath))
                    {
                        try
                        {
                            string dir = Path.GetDirectoryName(logPath);
                            if (!string.IsNullOrEmpty(dir) && !Directory.Exists(dir))
                            {
                                Directory.CreateDirectory(dir);
                            }
                            if (File.Exists(logPath) && new FileInfo(logPath).Length > 1000000)
                            {
                                File.WriteAllText(logPath, "", Utf8);
                            }
                            File.AppendAllText(logPath, line + Environment.NewLine, Utf8);
                        }
                        catch
                        {
                            // Logging must never stop the overlay.
                        }
                    }
                }
                try { Console.Error.WriteLine(line); } catch { }
            }
            catch
            {
                // Logging must never stop the overlay.
            }
        }
    }

    internal static class Clock
    {
        private static readonly DateTime Epoch = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);

        public static long NowMs()
        {
            return (long)(DateTime.UtcNow - Epoch).TotalMilliseconds;
        }
    }

    internal static class ScreenProbe
    {
        public static bool TrySample(int x, int y, uint rop, out uint color)
        {
            color = 0;
            IntPtr screen = IntPtr.Zero;
            IntPtr mem = IntPtr.Zero;
            IntPtr bmp = IntPtr.Zero;
            IntPtr old = IntPtr.Zero;
            try
            {
                screen = Native.GetDC(IntPtr.Zero);
                if (screen == IntPtr.Zero) return false;
                mem = Native.CreateCompatibleDC(screen);
                if (mem == IntPtr.Zero) return false;
                bmp = Native.CreateCompatibleBitmap(screen, 1, 1);
                if (bmp == IntPtr.Zero) return false;
                old = Native.SelectObject(mem, bmp);
                if (old == IntPtr.Zero) return false;
                if (!Native.BitBlt(mem, 0, 0, 1, 1, screen, x, y, rop)) return false;
                color = Native.GetPixel(mem, 0, 0);
                if (color == 0xFFFFFFFF) return false;
                return true;
            }
            catch
            {
                return false;
            }
            finally
            {
                try { if (old != IntPtr.Zero && mem != IntPtr.Zero) Native.SelectObject(mem, old); } catch { }
                try { if (bmp != IntPtr.Zero) Native.DeleteObject(bmp); } catch { }
                try { if (mem != IntPtr.Zero) Native.DeleteDC(mem); } catch { }
                try { if (screen != IntPtr.Zero) Native.ReleaseDC(IntPtr.Zero, screen); } catch { }
            }
        }
    }

    internal static class UiDraw
    {
        public static GraphicsPath RoundedRect(RectangleF rect, float radius)
        {
            GraphicsPath path = new GraphicsPath();
            float d = radius * 2f;
            if (d <= 0f)
            {
                path.AddRectangle(rect);
                return path;
            }
            if (d > rect.Width) d = rect.Width;
            if (d > rect.Height) d = rect.Height;
            path.AddArc(rect.X, rect.Y, d, d, 180f, 90f);
            path.AddArc(rect.Right - d, rect.Y, d, d, 270f, 90f);
            path.AddArc(rect.Right - d, rect.Bottom - d, d, d, 0f, 90f);
            path.AddArc(rect.X, rect.Bottom - d, d, d, 90f, 90f);
            path.CloseFigure();
            return path;
        }

        public static Font CreateFont(string family, float pixelSize, FontStyle style)
        {
            float size = pixelSize < 6f ? 6f : pixelSize;
            try
            {
                return new Font(family, size, style, GraphicsUnit.Pixel);
            }
            catch
            {
                return new Font(FontFamily.GenericSansSerif, size, style, GraphicsUnit.Pixel);
            }
        }

        public static void DrawMonitorIcon(Graphics g, RectangleF r, Color color)
        {
            if (r.Width <= 2f || r.Height <= 2f) return;
            using (Pen pen = new Pen(color, Math.Max(1.2f, r.Height * 0.085f)))
            {
                pen.StartCap = LineCap.Round;
                pen.EndCap = LineCap.Round;
                pen.LineJoin = LineJoin.Round;
                float screenH = r.Height * 0.66f;
                RectangleF screen = new RectangleF(r.X, r.Y, r.Width, screenH);
                using (GraphicsPath p = RoundedRect(screen, screenH * 0.16f))
                {
                    g.DrawPath(pen, p);
                }
                float cx = r.X + r.Width * 0.5f;
                g.DrawLine(pen, cx, r.Y + screenH, cx, r.Y + r.Height * 0.88f);
                g.DrawLine(pen, r.X + r.Width * 0.28f, r.Y + r.Height * 0.88f, r.X + r.Width * 0.72f, r.Y + r.Height * 0.88f);
            }
        }
    }

    internal sealed class VisualForm : Form
    {
        public static readonly Color MarkerColor1 = Color.FromArgb(1, 2, 3);
        public static readonly Color MarkerColor2 = Color.FromArgb(254, 127, 58);
        public static readonly uint MarkerRef1 = ToColorRef(MarkerColor1);
        public static readonly uint MarkerRef2 = ToColorRef(MarkerColor2);

        private bool ending;
        private int screenOriginX;
        private int screenOriginY;

        public bool LayerAttributesOk { get; private set; }
        public bool HasPainted { get; private set; }

        public static uint ToColorRef(Color c)
        {
            return (uint)(c.R | (c.G << 8) | (c.B << 16));
        }

        public static Rectangle GetMarkerScreenRect1()
        {
            return new Rectangle(8, 8, 14, 14);
        }

        public static Rectangle GetMarkerScreenRect2()
        {
            int width = Native.GetSystemMetrics(0);
            if (width < 200) width = 200;
            return new Rectangle(width - 24, 8, 14, 14);
        }

        public VisualForm()
        {
            AutoScaleMode = AutoScaleMode.None;
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.Manual;
            TopMost = true;
            ControlBox = false;
            Text = "Client Connect remote maintenance";
            BackColor = Color.FromArgb(7, 12, 23);
            DoubleBuffered = true;
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
            SetStyle(ControlStyles.Selectable, false);

            screenOriginX = Native.GetSystemMetrics(Native.SM_XVIRTUALSCREEN);
            screenOriginY = Native.GetSystemMetrics(Native.SM_YVIRTUALSCREEN);
            int vw = Native.GetSystemMetrics(Native.SM_CXVIRTUALSCREEN);
            int vh = Native.GetSystemMetrics(Native.SM_CYVIRTUALSCREEN);
            if (vw <= 0 || vh <= 0)
            {
                Rectangle vs = SystemInformation.VirtualScreen;
                screenOriginX = vs.X;
                screenOriginY = vs.Y;
                vw = vs.Width;
                vh = vs.Height;
            }
            Bounds = new Rectangle(screenOriginX, screenOriginY, vw, vh);
        }

        protected override bool ShowWithoutActivation
        {
            get { return true; }
        }

        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams cp = base.CreateParams;
                cp.Style = unchecked((int)0x80000000);
                cp.ExStyle |= Native.WS_EX_LAYERED | Native.WS_EX_TRANSPARENT | Native.WS_EX_TOOLWINDOW | Native.WS_EX_NOACTIVATE;
                cp.ExStyle &= ~Native.WS_EX_APPWINDOW;
                return cp;
            }
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            bool ok = Native.SetLayeredWindowAttributes(Handle, 0, 255, Native.LWA_ALPHA);
            int err = ok ? 0 : Marshal.GetLastWin32Error();
            LayerAttributesOk = ok;
            if (!ok)
            {
                OverlayLog.Write("SetLayeredWindowAttributes failed on visual window (error " + err + ")");
            }
        }

        public void SetFullscreenBounds()
        {
            int vx = Native.GetSystemMetrics(Native.SM_XVIRTUALSCREEN);
            int vy = Native.GetSystemMetrics(Native.SM_YVIRTUALSCREEN);
            int vw = Native.GetSystemMetrics(Native.SM_CXVIRTUALSCREEN);
            int vh = Native.GetSystemMetrics(Native.SM_CYVIRTUALSCREEN);
            if (vw <= 0 || vh <= 0) return;
            bool changed = vx != screenOriginX || vy != screenOriginY || vw != Width || vh != Height;
            screenOriginX = vx;
            screenOriginY = vy;
            if (IsHandleCreated)
            {
                Native.SetWindowPos(Handle, Native.HWND_TOPMOST, vx, vy, vw, vh, Native.SWP_NOACTIVATE | Native.SWP_SHOWWINDOW);
                if (changed) Invalidate();
            }
            else
            {
                Bounds = new Rectangle(vx, vy, vw, vh);
            }
        }

        public void ApplyTopMost()
        {
            if (!IsHandleCreated) return;
            Native.SetWindowPos(Handle, Native.HWND_TOPMOST, 0, 0, 0, 0, Native.SWP_NOMOVE | Native.SWP_NOSIZE | Native.SWP_NOACTIVATE);
        }

        public void SetEnding(bool value)
        {
            ending = value;
            Invalidate();
        }

        private Rectangle ToClientMarker(Rectangle screenRect)
        {
            return new Rectangle(screenRect.X - screenOriginX, screenRect.Y - screenOriginY, screenRect.Width, screenRect.Height);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            Graphics g = e.Graphics;
            int w = ClientSize.Width;
            int h = ClientSize.Height;
            if (w <= 0 || h <= 0) return;

            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;

            float dpi = 1f;
            try
            {
                uint d = Native.GetDpiForSystem();
                if (d >= 48 && d <= 960) dpi = d / 96f;
            }
            catch { }
            float s = Math.Min(dpi, Math.Min(w / 1366f, h / 768f));
            if (s < 0.5f) s = 0.5f;
            if (s > 4f) s = 4f;

            using (LinearGradientBrush bg = new LinearGradientBrush(new RectangleF(0f, 0f, w, h), Color.FromArgb(20, 38, 68), Color.FromArgb(7, 12, 23), 45f))
            {
                g.FillRectangle(bg, 0, 0, w, h);
            }
            using (SolidBrush glow = new SolidBrush(Color.FromArgb(22, 59, 130, 246)))
            {
                g.FillEllipse(glow, w * 0.18f, -h * 0.32f, w * 0.64f, h * 0.82f);
            }

            float marginX = Math.Max(20f, 64f * s);
            float marginY = Math.Max(18f, 44f * s);
            float headerH = Math.Max(24f, 38f * s);
            float maxMiddleW = Math.Max(120f, w - marginX * 2f);
            float cardH = Math.Min(166f * s, h * 0.28f);
            if (cardH < 72f * s) cardH = 72f * s;
            float cardW = Math.Min(maxMiddleW, 1700f * s);
            RectangleF card = new RectangleF((w - cardW) / 2f, h - marginY - cardH, cardW, cardH);

            UiDraw.DrawMonitorIcon(g, new RectangleF(marginX, marginY + 2f * s, headerH * 0.9f, headerH * 0.9f), Color.FromArgb(191, 219, 254));
            using (Font titleFont = UiDraw.CreateFont("Segoe UI", 21f * s, FontStyle.Bold))
            using (SolidBrush titleBrush = new SolidBrush(Color.FromArgb(226, 232, 240)))
            {
                g.DrawString("Client Connect", titleFont, titleBrush, marginX + headerH * 1.05f, marginY + 2f * s);
            }

            using (GraphicsPath cardPath = UiDraw.RoundedRect(card, 14f * s))
            using (SolidBrush cardFill = new SolidBrush(Color.FromArgb(14, 26, 47)))
            using (Pen cardPen = new Pen(Color.FromArgb(36, 59, 94), Math.Max(1f, 1.2f * s)))
            {
                g.FillPath(cardFill, cardPath);
                g.DrawPath(cardPen, cardPath);
            }

            float padX = 28f * s;
            float padY = 20f * s;
            RectangleF cardTitleRect = new RectangleF(card.X + padX, card.Y + padY, Math.Max(40f, card.Width - padX * 2f), 28f * s);
            using (Font cardTitleFont = UiDraw.CreateFont("Segoe UI", 18f * s, FontStyle.Bold))
            using (SolidBrush cardTitleBrush = new SolidBrush(Color.FromArgb(241, 245, 249)))
            using (StringFormat sf = new StringFormat())
            {
                sf.Alignment = StringAlignment.Near;
                sf.LineAlignment = StringAlignment.Near;
                sf.Trimming = StringTrimming.Word;
                g.DrawString("This is a remote support session, not a Windows Update.", cardTitleFont, cardTitleBrush, cardTitleRect, sf);
            }
            RectangleF cardBodyRect = new RectangleF(card.X + padX, card.Y + padY + 30f * s, Math.Max(40f, card.Width - padX * 2f), Math.Max(20f, card.Height - padY * 2f - 30f * s));
            using (Font cardBodyFont = UiDraw.CreateFont("Segoe UI", 14f * s, FontStyle.Regular))
            using (SolidBrush cardBodyBrush = new SolidBrush(Color.FromArgb(148, 163, 184)))
            using (StringFormat sf = new StringFormat())
            {
                sf.Alignment = StringAlignment.Near;
                sf.LineAlignment = StringAlignment.Near;
                sf.Trimming = StringTrimming.Word;
                g.DrawString("Client Connect remote support stays active only while the technician is connected. Windows and your apps remain unlocked and usable. To stop the session at any time, click the red End remote support session button shown on your primary display.", cardBodyFont, cardBodyBrush, cardBodyRect, sf);
            }

            float top = marginY + headerH + 22f * s;
            float bottom = card.Y - 18f * s;
            float avail = bottom - top;
            if (avail < 80f) avail = 80f;

            string heading = "Remote maintenance in progress";
            string subtitleText = ending ? "Ending the remote support session..." : "A support technician is working on your device.";
            string noteText = "You may see the mouse move or windows open. That is the technician using remote support.";

            float stackContentW = Math.Max(120f, Math.Min(maxMiddleW * 0.84f, 1050f * s));
            Font headFont = null;
            Font subFont = null;
            Font noteFont = null;
            try
            {
                headFont = UiDraw.CreateFont("Segoe UI", 44f * s, FontStyle.Bold);
                float measured = g.MeasureString(heading, headFont).Width;
                if (measured > maxMiddleW && measured > 0f)
                {
                    float newPx = Math.Max(14f, 44f * s * (maxMiddleW / measured));
                    headFont.Dispose();
                    headFont = UiDraw.CreateFont("Segoe UI", newPx, FontStyle.Bold);
                }
                subFont = UiDraw.CreateFont("Segoe UI", 21f * s, FontStyle.Regular);
                noteFont = UiDraw.CreateFont("Segoe UI", 15f * s, FontStyle.Regular);

                float headH = headFont.GetHeight(g);
                float subH = g.MeasureString(subtitleText, subFont, (int)stackContentW).Height;
                float noteH = g.MeasureString(noteText, noteFont, (int)stackContentW).Height;
                float iconD = Math.Max(32f, Math.Min(104f * s, avail * 0.28f));
                float gap1 = 22f * s;
                float gap2 = 18f * s;
                float gap3 = 16f * s;
                float gap4 = 10f * s;
                float barH = Math.Max(4f, 6f * s);
                float total = iconD + gap1 + headH + gap2 + barH + gap3 + subH + gap4 + noteH;
                float y = top + Math.Max(0f, (avail - total) / 2f);

                RectangleF circle = new RectangleF((w - iconD) / 2f, y, iconD, iconD);
                using (SolidBrush cb = new SolidBrush(Color.FromArgb(18, 35, 62)))
                {
                    g.FillEllipse(cb, circle);
                }
                using (Pen cp = new Pen(Color.FromArgb(43, 74, 118), Math.Max(1f, 1.5f * s)))
                {
                    g.DrawEllipse(cp, circle);
                }
                UiDraw.DrawMonitorIcon(g, new RectangleF(circle.X + iconD * 0.27f, circle.Y + iconD * 0.29f, iconD * 0.46f, iconD * 0.42f), Color.FromArgb(147, 197, 253));
                y += iconD + gap1;

                using (SolidBrush headBrush = new SolidBrush(Color.FromArgb(248, 250, 252)))
                using (StringFormat sf = new StringFormat())
                {
                    sf.Alignment = StringAlignment.Center;
                    sf.LineAlignment = StringAlignment.Center;
                    sf.Trimming = StringTrimming.Word;
                    g.DrawString(heading, headFont, headBrush, new RectangleF(marginX, y, maxMiddleW, headH), sf);
                }
                y += headH + gap2;

                float barW = Math.Max(120f, Math.Min(460f * s, maxMiddleW));
                float barX = (w - barW) / 2f;
                RectangleF bar = new RectangleF(barX, y, barW, barH);
                using (GraphicsPath bp = UiDraw.RoundedRect(bar, barH / 2f))
                using (SolidBrush bb = new SolidBrush(Color.FromArgb(30, 41, 59)))
                {
                    g.FillPath(bb, bp);
                }
                float fillW = Math.Max(barH * 2f, barW * 0.38f);
                RectangleF fill = new RectangleF(barX, y, fillW, barH);
                using (GraphicsPath fp = UiDraw.RoundedRect(fill, barH / 2f))
                using (LinearGradientBrush fb = new LinearGradientBrush(fill, Color.FromArgb(96, 165, 250), Color.FromArgb(147, 197, 253), 0f))
                {
                    g.FillPath(fb, fp);
                }
                y += barH + gap3;

                using (SolidBrush subBrush = new SolidBrush(Color.FromArgb(219, 234, 254)))
                using (StringFormat sf = new StringFormat())
                {
                    sf.Alignment = StringAlignment.Center;
                    sf.LineAlignment = StringAlignment.Near;
                    sf.Trimming = StringTrimming.Word;
                    g.DrawString(subtitleText, subFont, subBrush, new RectangleF((w - stackContentW) / 2f, y, stackContentW, subH + 4f), sf);
                }
                y += subH + gap4;

                using (SolidBrush noteBrush = new SolidBrush(Color.FromArgb(148, 163, 184)))
                using (StringFormat sf = new StringFormat())
                {
                    sf.Alignment = StringAlignment.Center;
                    sf.LineAlignment = StringAlignment.Near;
                    sf.Trimming = StringTrimming.Word;
                    g.DrawString(noteText, noteFont, noteBrush, new RectangleF((w - stackContentW) / 2f, y, stackContentW, noteH + 4f), sf);
                }
            }
            finally
            {
                if (headFont != null) headFont.Dispose();
                if (subFont != null) subFont.Dispose();
                if (noteFont != null) noteFont.Dispose();
            }

            // Tiny probe markers drawn last so the capture probe samples exactly
            // these pixels. They are only visible to the local user.
            Rectangle m1 = ToClientMarker(GetMarkerScreenRect1());
            Rectangle m2 = ToClientMarker(GetMarkerScreenRect2());
            using (SolidBrush mb1 = new SolidBrush(MarkerColor1))
            {
                g.FillRectangle(mb1, m1);
            }
            using (SolidBrush mb2 = new SolidBrush(MarkerColor2))
            {
                g.FillRectangle(mb2, m2);
            }
            HasPainted = true;
        }
    }

    internal sealed class ButtonForm : Form
    {
        public delegate void ClickHandler();
        public ClickHandler OnActivate;

        private bool hover;
        private bool pressed;
        private bool clickEnabled = true;
        private string caption = "End remote support session";
        private readonly float scale;

        public float ScaleFactor
        {
            get { return scale; }
        }

        public ButtonForm()
        {
            AutoScaleMode = AutoScaleMode.None;
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.Manual;
            TopMost = true;
            ControlBox = false;
            Text = "Client Connect end remote support";
            BackColor = Color.FromArgb(185, 28, 28);
            DoubleBuffered = true;
            SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
            SetStyle(ControlStyles.Selectable, false);

            float dpi = 1f;
            try
            {
                uint d = Native.GetDpiForSystem();
                if (d >= 48 && d <= 960) dpi = d / 96f;
            }
            catch { }
            scale = Math.Max(1f, Math.Min(dpi, 3f));
            Size = new Size((int)Math.Round(380f * scale), (int)Math.Round(68f * scale));
            Cursor = Cursors.Hand;
        }

        protected override bool ShowWithoutActivation
        {
            get { return true; }
        }

        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams cp = base.CreateParams;
                cp.Style = unchecked((int)0x80000000);
                cp.ExStyle |= Native.WS_EX_TOOLWINDOW | Native.WS_EX_NOACTIVATE;
                cp.ExStyle &= ~(Native.WS_EX_APPWINDOW | Native.WS_EX_LAYERED | Native.WS_EX_TRANSPARENT);
                return cp;
            }
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == Native.WM_MOUSEACTIVATE)
            {
                m.Result = (IntPtr)Native.MA_NOACTIVATE;
                return;
            }
            base.WndProc(ref m);
        }

        public void ApplyTopMost()
        {
            if (!IsHandleCreated) return;
            Native.SetWindowPos(Handle, Native.HWND_TOPMOST, 0, 0, 0, 0, Native.SWP_NOMOVE | Native.SWP_NOSIZE | Native.SWP_NOACTIVATE);
        }

        public void SetEnding(string text)
        {
            clickEnabled = false;
            pressed = false;
            hover = false;
            caption = text;
            Cursor = Cursors.Default;
            Invalidate();
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            Graphics g = e.Graphics;
            int w = ClientSize.Width;
            int h = ClientSize.Height;
            if (w <= 0 || h <= 0) return;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;

            RectangleF outer = new RectangleF(1f, 1f, w - 2f, h - 2f);
            Color fill;
            if (!clickEnabled || pressed) fill = Color.FromArgb(153, 27, 27);
            else if (hover) fill = Color.FromArgb(185, 28, 28);
            else fill = Color.FromArgb(220, 38, 38);
            using (GraphicsPath path = UiDraw.RoundedRect(outer, 9f * scale))
            using (SolidBrush brush = new SolidBrush(fill))
            using (Pen pen = new Pen(clickEnabled ? Color.FromArgb(248, 113, 113) : Color.FromArgb(185, 28, 28), Math.Max(1f, 1.4f * scale)))
            {
                g.FillPath(brush, path);
                g.DrawPath(pen, path);
            }
            using (Font font = UiDraw.CreateFont("Segoe UI", 16.5f * scale, FontStyle.Bold))
            using (SolidBrush textBrush = new SolidBrush(clickEnabled ? Color.White : Color.FromArgb(205, 254, 226, 226)))
            using (StringFormat sf = new StringFormat())
            {
                sf.Alignment = StringAlignment.Center;
                sf.LineAlignment = StringAlignment.Center;
                sf.Trimming = StringTrimming.Word;
                g.DrawString(caption, font, textBrush, new RectangleF(4f, 0f, w - 8f, h), sf);
            }
        }

        protected override void OnMouseEnter(EventArgs e)
        {
            base.OnMouseEnter(e);
            hover = true;
            Invalidate();
        }

        protected override void OnMouseLeave(EventArgs e)
        {
            base.OnMouseLeave(e);
            hover = false;
            if (!Capture) pressed = false;
            Invalidate();
        }

        protected override void OnMouseMove(MouseEventArgs e)
        {
            base.OnMouseMove(e);
            bool over = ClientRectangle.Contains(e.Location);
            if (hover != over)
            {
                hover = over;
                Invalidate();
            }
        }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            base.OnMouseDown(e);
            if (clickEnabled && e.Button == MouseButtons.Left)
            {
                pressed = true;
                Capture = true;
                Invalidate();
            }
        }

        protected override void OnMouseUp(MouseEventArgs e)
        {
            base.OnMouseUp(e);
            if (e.Button != MouseButtons.Left) return;
            bool wasPressed = pressed;
            pressed = false;
            Capture = false;
            Invalidate();
            if (wasPressed && clickEnabled && ClientRectangle.Contains(e.Location))
            {
                ClickHandler handler = OnActivate;
                if (handler != null) handler();
            }
        }

        protected override void OnMouseCaptureChanged(EventArgs e)
        {
            base.OnMouseCaptureChanged(e);
            if (!Capture && pressed)
            {
                pressed = false;
                Invalidate();
            }
        }
    }

    internal sealed class OverlayController : ApplicationContext
    {
        private const long LeaseStaleMs = 15000;
        private const int ProbeMaxAttempts = 20;

        private readonly int parentPid;
        private readonly string leasePath;
        private readonly string endRequestPath;
        private readonly string readyPath;
        private readonly int pid = Process.GetCurrentProcess().Id;

        private VisualForm visual;
        private ButtonForm button;
        private Timer watchTimer;
        private Timer probeTimer;
        private bool closing;
        private bool loopStarted;
        private bool probePassed;
        private int probeAttempts;
        private int leaseReadFailures;

        private bool pre1srcOk;
        private bool pre1capOk;
        private bool pre2srcOk;
        private bool pre2capOk;
        private uint pre1src;
        private uint pre1cap;
        private uint pre2src;
        private uint pre2cap;

        public bool Closing
        {
            get { return closing; }
        }

        public int ExitCode { get; private set; }

        public OverlayController(int parentPid, string leasePath, string endRequestPath, string readyPath)
        {
            this.parentPid = parentPid;
            this.leasePath = leasePath;
            this.endRequestPath = endRequestPath;
            this.readyPath = readyPath;
        }

        public void MarkLoopStarted()
        {
            loopStarted = true;
        }

        private void CaptureBackground()
        {
            Rectangle m1 = VisualForm.GetMarkerScreenRect1();
            Rectangle m2 = VisualForm.GetMarkerScreenRect2();
            int x1 = m1.X + m1.Width / 2;
            int y1 = m1.Y + m1.Height / 2;
            int x2 = m2.X + m2.Width / 2;
            int y2 = m2.Y + m2.Height / 2;
            uint ropBoth = Native.SRCCOPY | Native.CAPTUREBLT;
            pre1srcOk = ScreenProbe.TrySample(x1, y1, Native.SRCCOPY, out pre1src);
            pre1capOk = ScreenProbe.TrySample(x1, y1, ropBoth, out pre1cap);
            pre2srcOk = ScreenProbe.TrySample(x2, y2, Native.SRCCOPY, out pre2src);
            pre2capOk = ScreenProbe.TrySample(x2, y2, ropBoth, out pre2cap);
            OverlayLog.Write("capture probe background: m1(" + x1 + "," + y1 + ") srcOk=" + pre1srcOk + " src=0x" + pre1src.ToString("X8") + " capOk=" + pre1capOk + " cap=0x" + pre1cap.ToString("X8") + "; m2(" + x2 + "," + y2 + ") srcOk=" + pre2srcOk + " src=0x" + pre2src.ToString("X8") + " capOk=" + pre2capOk + " cap=0x" + pre2cap.ToString("X8"));
        }

        public bool Begin()
        {
            try
            {
                OverlayLog.Write("starting overlay windows (parent pid " + parentPid + ")");
                CaptureBackground();
                visual = new VisualForm();
                button = new ButtonForm();
                button.OnActivate = new ButtonForm.ClickHandler(HandleEndClick);

                visual.Show();
                button.Show();
                visual.SetFullscreenBounds();
                visual.ApplyTopMost();
                PositionButton();
                button.ApplyTopMost();

                if (!visual.LayerAttributesOk)
                {
                    FailStartup("SetLayeredWindowAttributes failed on visual window");
                    return false;
                }

                bool visualAffinity = EnsureAffinity(visual.Handle, "visual", true);
                bool buttonAffinity = EnsureAffinity(button.Handle, "button", true);
                if (!visualAffinity || !buttonAffinity)
                {
                    FailStartup("SetWindowDisplayAffinity failed or was not retained after show");
                    return false;
                }

                OverlayLog.Write("windows shown: visual=WS_EX_LAYERED|WS_EX_TRANSPARENT with WDA_EXCLUDEFROMCAPTURE verified; button=non-layered with WDA_EXCLUDEFROMCAPTURE verified");

                watchTimer = new Timer();
                watchTimer.Interval = 1000;
                watchTimer.Tick += OnWatchdogTick;
                probeTimer = new Timer();
                probeTimer.Interval = 300;
                probeTimer.Tick += OnProbeTick;
                watchTimer.Start();
                probeTimer.Start();

                try
                {
                    visual.BeginInvoke(new MethodInvoker(delegate
                    {
                        if (closing) return;
                        if (!EnsureAffinity(visual.Handle, "visual(post-message)", true))
                        {
                            CloseOverlay("visual display affinity failed after window messages", 3);
                            return;
                        }
                        if (!EnsureAffinity(button.Handle, "button(post-message)", true))
                        {
                            CloseOverlay("button display affinity failed after window messages", 3);
                            return;
                        }
                        try { visual.Refresh(); } catch { }
                    }));
                }
                catch
                {
                    // The probe timer and watchdog still verify affinity and paint state.
                }
                return true;
            }
            catch (Exception ex)
            {
                FailStartup("could not show overlay windows: " + ex);
                return false;
            }
        }

        private void FailStartup(string reason)
        {
            closing = true;
            ExitCode = 3;
            OverlayLog.Write("startup failed: " + reason);
            try { if (watchTimer != null) watchTimer.Stop(); } catch { }
            try { if (probeTimer != null) probeTimer.Stop(); } catch { }
            RemoveReady();
            try
            {
                if (button != null)
                {
                    button.Hide();
                    button.Close();
                    button.Dispose();
                    button = null;
                }
            }
            catch { }
            try
            {
                if (visual != null)
                {
                    visual.Hide();
                    visual.Close();
                    visual.Dispose();
                    visual = null;
                }
            }
            catch { }
        }

        public void ReportUiException()
        {
            CloseOverlay("unhandled UI exception", 3);
        }

        private void CloseOverlay(string reason, int code)
        {
            if (closing) return;
            closing = true;
            ExitCode = code;
            OverlayLog.Write("closing: " + reason);
            try { if (watchTimer != null) watchTimer.Stop(); } catch { }
            try { if (probeTimer != null) probeTimer.Stop(); } catch { }
            RemoveReady();
            try
            {
                if (button != null)
                {
                    button.Hide();
                    button.Close();
                    button.Dispose();
                    button = null;
                }
            }
            catch { }
            try
            {
                if (visual != null)
                {
                    visual.Hide();
                    visual.Close();
                    visual.Dispose();
                    visual = null;
                }
            }
            catch { }
            if (loopStarted)
            {
                try { ExitThread(); } catch { }
            }
        }

        private static bool EnsureAffinity(IntPtr hwnd, string label, bool verbose)
        {
            if (hwnd == IntPtr.Zero)
            {
                if (verbose) OverlayLog.Write(label + " display affinity check skipped: no window handle");
                return false;
            }
            uint current;
            bool getOk = Native.GetWindowDisplayAffinity(hwnd, out current);
            if (getOk && current == Native.WDA_EXCLUDEFROMCAPTURE)
            {
                if (verbose)
                {
                    OverlayLog.Write(label + " display affinity verified: value=0x" + current.ToString("X"));
                }
                return true;
            }
            int getErr = getOk ? 0 : Marshal.GetLastWin32Error();
            bool setOk = Native.SetWindowDisplayAffinity(hwnd, Native.WDA_EXCLUDEFROMCAPTURE);
            int setErr = setOk ? 0 : Marshal.GetLastWin32Error();
            uint after;
            bool afterOk = Native.GetWindowDisplayAffinity(hwnd, out after);
            int afterErr = afterOk ? 0 : Marshal.GetLastWin32Error();
            OverlayLog.Write(label + " display affinity apply: beforeGetOk=" + getOk + " before=0x" + current.ToString("X") + " beforeErr=" + getErr + " setOk=" + setOk + " setErr=" + setErr + " afterGetOk=" + afterOk + " after=0x" + after.ToString("X") + " afterErr=" + afterErr);
            return setOk && afterOk && after == Native.WDA_EXCLUDEFROMCAPTURE;
        }

        private bool VerifyAffinity()
        {
            if (visual == null || button == null) return false;
            if (!visual.IsHandleCreated || !button.IsHandleCreated) return false;
            bool ok = true;
            if (!EnsureAffinity(visual.Handle, "visual", false)) ok = false;
            if (!EnsureAffinity(button.Handle, "button", false)) ok = false;
            return ok;
        }

        private void RemoveReady()
        {
            RemoveFile(readyPath);
        }

        private static void RemoveFile(string path)
        {
            try
            {
                if (!string.IsNullOrEmpty(path) && File.Exists(path)) File.Delete(path);
            }
            catch { }
        }

        private void TouchReady()
        {
            try
            {
                string dir = Path.GetDirectoryName(readyPath);
                if (!string.IsNullOrEmpty(dir) && !Directory.Exists(dir)) Directory.CreateDirectory(dir);
                string tmp = readyPath + "." + pid + ".tmp";
                File.WriteAllText(tmp, Clock.NowMs().ToString(CultureInfo.InvariantCulture), new UTF8Encoding(false));
                if (!Native.MoveFileEx(tmp, readyPath, 1u | 8u))
                {
                    File.Copy(tmp, readyPath, true);
                    try { File.Delete(tmp); } catch { }
                }
            }
            catch (Exception ex)
            {
                OverlayLog.Write("could not write ready marker: " + ex.Message);
            }
        }

        private void PositionButton()
        {
            if (button == null || !button.IsHandleCreated) return;
            Native.RECT work = new Native.RECT();
            int left;
            int top;
            int right;
            int bottom;
            if (Native.SystemParametersInfo(Native.SPI_GETWORKAREA, 0, ref work, 0))
            {
                left = work.Left;
                top = work.Top;
                right = work.Right;
                bottom = work.Bottom;
            }
            else
            {
                Rectangle wa = Screen.PrimaryScreen.WorkingArea;
                left = wa.Left;
                top = wa.Top;
                right = wa.Right;
                bottom = wa.Bottom;
            }
            int margin = (int)Math.Round(32f * button.ScaleFactor);
            int x = Math.Max(left, right - button.Width - margin);
            int y = Math.Max(top, bottom - button.Height - margin);
            Native.SetWindowPos(button.Handle, Native.HWND_TOPMOST, x, y, button.Width, button.Height, Native.SWP_NOACTIVATE | Native.SWP_SHOWWINDOW);
        }

        private void HandleEndClick()
        {
            if (closing) return;
            OverlayLog.Write("local user clicked End remote support session");
            try
            {
                string dir = Path.GetDirectoryName(endRequestPath);
                if (!string.IsNullOrEmpty(dir) && !Directory.Exists(dir)) Directory.CreateDirectory(dir);
                File.WriteAllText(endRequestPath, Clock.NowMs().ToString(CultureInfo.InvariantCulture), new UTF8Encoding(false));
                if (button != null) button.SetEnding("Ending remote support...");
                if (visual != null) visual.SetEnding(true);
            }
            catch (Exception ex)
            {
                OverlayLog.Write("could not write end request: " + ex.Message);
            }
        }

        private void OnWatchdogTick(object sender, EventArgs e)
        {
            if (closing) return;

            if (parentPid > 0)
            {
                try
                {
                    Process parent = Process.GetProcessById(parentPid);
                    if (parent.HasExited)
                    {
                        CloseOverlay("companion process exited", 0);
                        return;
                    }
                }
                catch
                {
                    CloseOverlay("companion process exited", 0);
                    return;
                }
            }

            try
            {
                if (!File.Exists(leasePath))
                {
                    CloseOverlay("lease missing", 0);
                    return;
                }
                bool readOk = false;
                string text = "";
                try
                {
                    text = File.ReadAllText(leasePath).Trim();
                    readOk = true;
                }
                catch (IOException)
                {
                    readOk = false;
                }
                catch (UnauthorizedAccessException)
                {
                    readOk = false;
                }
                if (!readOk || text.Length == 0)
                {
                    leaseReadFailures++;
                    if (leaseReadFailures >= 3)
                    {
                        CloseOverlay("lease unreadable", 0);
                        return;
                    }
                }
                else
                {
                    long stamp;
                    if (!long.TryParse(text, NumberStyles.Integer, CultureInfo.InvariantCulture, out stamp))
                    {
                        leaseReadFailures++;
                        if (leaseReadFailures >= 3)
                        {
                            CloseOverlay("lease unreadable", 0);
                            return;
                        }
                    }
                    else
                    {
                        leaseReadFailures = 0;
                        if (Clock.NowMs() - stamp > LeaseStaleMs)
                        {
                            CloseOverlay("lease expired", 0);
                            return;
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                leaseReadFailures++;
                OverlayLog.Write("lease check failed: " + ex.Message);
                if (leaseReadFailures >= 3)
                {
                    CloseOverlay("lease unreadable", 0);
                    return;
                }
            }

            if (!VerifyAffinity())
            {
                CloseOverlay("display affinity could not be verified", 3);
                return;
            }

            try
            {
                if (visual != null)
                {
                    visual.SetFullscreenBounds();
                    visual.ApplyTopMost();
                }
                PositionButton();
                if (button != null) button.ApplyTopMost();
            }
            catch (Exception ex)
            {
                OverlayLog.Write("reposition failed: " + ex.Message);
            }

            if (probePassed) TouchReady();
        }

        private void OnProbeTick(object sender, EventArgs e)
        {
            if (closing || probePassed) return;
            probeAttempts++;

            if (!VerifyAffinity())
            {
                CloseOverlay("display affinity unavailable during capture probe", 3);
                return;
            }

            if (visual == null || !visual.HasPainted)
            {
                if (probeAttempts >= ProbeMaxAttempts)
                {
                    CloseOverlay("capture probe: overlay window was never painted", 3);
                }
                return;
            }

            Rectangle m1 = VisualForm.GetMarkerScreenRect1();
            Rectangle m2 = VisualForm.GetMarkerScreenRect2();
            int x1 = m1.X + m1.Width / 2;
            int y1 = m1.Y + m1.Height / 2;
            int x2 = m2.X + m2.Width / 2;
            int y2 = m2.Y + m2.Height / 2;
            uint ropBoth = Native.SRCCOPY | Native.CAPTUREBLT;
            uint s1src = 0;
            uint s1cap = 0;
            uint s2src = 0;
            uint s2cap = 0;
            bool ok = ScreenProbe.TrySample(x1, y1, Native.SRCCOPY, out s1src)
                && ScreenProbe.TrySample(x1, y1, ropBoth, out s1cap)
                && ScreenProbe.TrySample(x2, y2, Native.SRCCOPY, out s2src)
                && ScreenProbe.TrySample(x2, y2, ropBoth, out s2cap);
            if (!ok)
            {
                if (probeAttempts >= ProbeMaxAttempts)
                {
                    OverlayLog.Write("capture probe could not read the screen after " + probeAttempts + " attempts; refusing to show an unverified overlay");
                    CloseOverlay("capture-probe-unavailable", 3);
                }
                return;
            }

            if (probeAttempts == 1)
            {
                OverlayLog.Write("capture probe sample 1: m1 src=0x" + s1src.ToString("X8") + " cap=0x" + s1cap.ToString("X8") + " (pre 0x" + pre1src.ToString("X8") + "/0x" + pre1cap.ToString("X8") + ", marker=0x" + VisualForm.MarkerRef1.ToString("X8") + "); m2 src=0x" + s2src.ToString("X8") + " cap=0x" + s2cap.ToString("X8") + " (pre 0x" + pre2src.ToString("X8") + "/0x" + pre2cap.ToString("X8") + ", marker=0x" + VisualForm.MarkerRef2.ToString("X8") + ")");
            }

            string failure = null;
            if (s1src == VisualForm.MarkerRef1 || s1cap == VisualForm.MarkerRef1)
            {
                failure = "capture-probe-detected-overlay-marker-1";
            }
            else if (s2src == VisualForm.MarkerRef2 || s2cap == VisualForm.MarkerRef2)
            {
                failure = "capture-probe-detected-overlay-marker-2";
            }
            else if ((pre1srcOk && pre1src != 0 && s1src == 0) || (pre1capOk && pre1cap != 0 && s1cap == 0))
            {
                failure = "capture-probe-black-fallback-marker-1";
            }
            else if ((pre2srcOk && pre2src != 0 && s2src == 0) || (pre2capOk && pre2cap != 0 && s2cap == 0))
            {
                failure = "capture-probe-black-fallback-marker-2";
            }

            if (failure != null)
            {
                OverlayLog.Write("capture probe failed (" + failure + "): m1 src=0x" + s1src.ToString("X8") + " cap=0x" + s1cap.ToString("X8") + "; m2 src=0x" + s2src.ToString("X8") + " cap=0x" + s2cap.ToString("X8") + "; refusing to show a capturable overlay");
                CloseOverlay(failure, 3);
                return;
            }

            probePassed = true;
            try { if (probeTimer != null) probeTimer.Stop(); } catch { }
            TouchReady();
            OverlayLog.Write("capture probe passed: m1 src=0x" + s1src.ToString("X8") + " cap=0x" + s1cap.ToString("X8") + "; m2 src=0x" + s2src.ToString("X8") + " cap=0x" + s2cap.ToString("X8") + "; overlay marked ready");
        }
    }

    public static class OverlayHost
    {
        private static void RemoveFile(string path)
        {
            try
            {
                if (!string.IsNullOrEmpty(path) && File.Exists(path)) File.Delete(path);
            }
            catch { }
        }

        public static int Run(int parentPid, string leasePath, string endRequestPath, string readyPath, string logPath)
        {
            OverlayLog.Init(logPath);
            try
            {
                try
                {
                    if (!Native.SetProcessDpiAwarenessContext(Native.DpiAwarenessContextPerMonitorAwareV2))
                    {
                        Native.SetProcessDPIAware();
                    }
                }
                catch
                {
                    try { Native.SetProcessDPIAware(); } catch { }
                }

                bool dwmEnabled;
                int hr = Native.DwmIsCompositionEnabled(out dwmEnabled);
                if (hr != 0 || !dwmEnabled)
                {
                    OverlayLog.Write("DWM composition unavailable (hr=" + hr + ", enabled=" + dwmEnabled + "); refusing to show a capture-excluded overlay");
                    return 3;
                }

                OverlayController controller = new OverlayController(parentPid, leasePath, endRequestPath, readyPath);
                Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
                Application.ThreadException += delegate(object sender, System.Threading.ThreadExceptionEventArgs args)
                {
                    OverlayLog.Write("unhandled UI exception: " + args.Exception);
                    controller.ReportUiException();
                };

                if (!controller.Begin())
                {
                    int failCode = controller.ExitCode == 0 ? 3 : controller.ExitCode;
                    controller.Dispose();
                    RemoveFile(readyPath);
                    OverlayLog.Write("exiting overlay host after startup failure (code " + failCode + ")");
                    return failCode;
                }

                controller.MarkLoopStarted();
                Application.Run(controller);
                RemoveFile(readyPath);
                int code = controller.ExitCode;
                OverlayLog.Write("exiting overlay host (code " + code + ")");
                controller.Dispose();
                return code;
            }
            catch (Exception ex)
            {
                OverlayLog.Write("fatal overlay host error: " + ex);
                RemoveFile(readyPath);
                return 1;
            }
        }
    }
}
'@

    if (-not ("ClientConnectOverlay.OverlayHost" -as [type])) {
        try {
            Add-Type -TypeDefinition $overlayCode -Language CSharp -ReferencedAssemblies @("System.dll", "System.Core.dll", "System.Drawing.dll", "System.Windows.Forms.dll")
        } catch {
            Write-Prelog "could not compile overlay host: $($_.Exception.Message)"
            exit 1
        }
    }

    $code = 1
    try {
        $code = [ClientConnectOverlay.OverlayHost]::Run([int]$ParentPid, $LeasePath, $EndRequestPath, $ReadyPath, $LogPath)
    } catch {
        Write-Prelog "overlay host threw: $($_.Exception.ToString())"
        $code = 1
    } finally {
        try {
            if (Test-Path -LiteralPath $ReadyPath) {
                Remove-Item -LiteralPath $ReadyPath -Force -ErrorAction SilentlyContinue
            }
        } catch { }
    }
    exit ([int]$code)
} catch {
    Write-Prelog "fatal: $($_.Exception.ToString())"
    try {
        if (Test-Path -LiteralPath $ReadyPath) {
            Remove-Item -LiteralPath $ReadyPath -Force -ErrorAction SilentlyContinue
        }
    } catch { }
    exit 1
}
