# Client Connect remote-maintenance overlay.
#
# Two cooperating windows in the signed-in user's desktop:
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
# The visual window's layered + WDA_EXCLUDEFROMCAPTURE combination is checked
# at startup with a GDI BitBlt screen probe (the same class of capture path
# MeshAgent uses). If the probe sees the overlay's marker pixel, or display
# affinity cannot be applied, both windows close and the ready file is never
# written; the agent then stops confirming the session heartbeat and the
# server ends the remote session. The probe is a safety check, not a substitute
# for the real Windows verification checklist in docs/remote-maintenance-overlay.md.

param(
    [int]$ParentPid = 0,
    [string]$LeasePath = (Join-Path $env:ProgramData "ClientConnect\overlay-lease"),
    [string]$EndRequestPath = (Join-Path $env:ProgramData "ClientConnect\overlay-end-request"),
    [string]$ReadyPath = (Join-Path $env:ProgramData "ClientConnect\overlay-ready"),
    [string]$LogPath = (Join-Path $env:ProgramData "ClientConnect\overlay.log")
)

$ErrorActionPreference = "Stop"
$LeaseStaleMs = 15000
$WdaExcludeFromCapture = 0x00000011
$GwlExStyle = -20
$WsExTransparent = 0x00000020
$WsExToolWindow = 0x00000080
$WsExLayered = 0x00080000
$WsExNoActivate = 0x08000000
$WsExAppWindow = 0x00040000
$LwaAlpha = 0x00000002
$SwpNoSize = 0x0001
$SwpNoMove = 0x0002
$SwpNoActivate = 0x0010
$SwpShowWindow = 0x0040
$ProbeMarkerColor = [uint32]0x00030201  # #010203 (COLORREF 0x00BBGGRR)

function Write-OverlayLog([string]$Message) {
    try {
        $dir = Split-Path -Parent $LogPath
        if ($dir -and -not (Test-Path -LiteralPath $dir)) {
            New-Item -ItemType Directory -Force -Path $dir | Out-Null
        }
        if (Test-Path -LiteralPath $LogPath) {
            if ((Get-Item -LiteralPath $LogPath).Length -gt 1000000) {
                Set-Content -LiteralPath $LogPath -Value "" -Encoding UTF8
            }
        }
        "$(Get-Date -Format o) [pid $PID] $Message" | Add-Content -LiteralPath $LogPath -Encoding UTF8
    } catch {
        # Logging must never stop the overlay.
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
        Write-OverlayLog "Windows build $build does not support WDA_EXCLUDEFROMCAPTURE; refusing to show an overlay that could be captured."
        exit 2
    }

    Add-Type -AssemblyName PresentationFramework
    Add-Type -AssemblyName PresentationCore
    Add-Type -AssemblyName WindowsBase

    if (-not ("ClientConnectNative" -as [type])) {
        Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class ClientConnectNative {
    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left, Top, Right, Bottom; }

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool SetWindowDisplayAffinity(IntPtr hWnd, uint dwAffinity);

    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW", SetLastError = true)]
    public static extern IntPtr GetWindowLongPtr(IntPtr hWnd, int nIndex);

    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW", SetLastError = true)]
    public static extern IntPtr SetWindowLongPtr(IntPtr hWnd, int nIndex, IntPtr dwNewLong);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool SetLayeredWindowAttributes(IntPtr hWnd, uint crKey, byte bAlpha, uint dwFlags);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool SystemParametersInfo(uint uiAction, uint uiParam, ref RECT pvParam, uint fWinIni);

    [DllImport("user32.dll")]
    public static extern int GetSystemMetrics(int nIndex);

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
}
"@
    }

    $visualXaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="Client Connect remote maintenance"
        WindowStyle="None" ResizeMode="NoResize" ShowInTaskbar="False"
        ShowActivated="False" Topmost="True" AllowsTransparency="False"
        WindowStartupLocation="Manual" Left="0" Top="0" Width="800" Height="600"
        Background="#070C17" Focusable="False" FontFamily="Segoe UI">
  <Grid>
    <Grid.Background>
      <RadialGradientBrush Center="0.5,0.38" GradientOrigin="0.5,0.38" RadiusX="0.85" RadiusY="0.85">
        <GradientStop Color="#162B4D" Offset="0" />
        <GradientStop Color="#0A1222" Offset="0.72" />
        <GradientStop Color="#070C17" Offset="1" />
      </RadialGradientBrush>
    </Grid.Background>
    <Grid Margin="64,44,64,44">
      <Grid.RowDefinitions>
        <RowDefinition Height="Auto" />
        <RowDefinition Height="*" />
        <RowDefinition Height="Auto" />
      </Grid.RowDefinitions>

      <StackPanel Grid.Row="0" Orientation="Horizontal" VerticalAlignment="Top" HorizontalAlignment="Left">
        <Viewbox Width="36" Height="36" Margin="0,0,12,0">
          <Canvas Width="32" Height="32">
            <Rectangle Canvas.Left="2.5" Canvas.Top="5.5" Width="27" Height="18" RadiusX="3.5" RadiusY="3.5" Stroke="#BFDBFE" StrokeThickness="2.2" />
            <Line X1="12" Y1="27.5" X2="20" Y2="27.5" Stroke="#BFDBFE" StrokeThickness="2.2" StrokeStartLineCap="Round" StrokeEndLineCap="Round" />
            <Line X1="16" Y1="23.5" X2="16" Y2="27.5" Stroke="#BFDBFE" StrokeThickness="2.2" />
            <Ellipse Canvas.Left="13.8" Canvas.Top="12.3" Width="4.4" Height="4.4" Fill="#BFDBFE" />
          </Canvas>
        </Viewbox>
        <TextBlock Text="Client Connect" Foreground="#E2E8F0" FontSize="22" FontWeight="SemiBold" VerticalAlignment="Center" />
      </StackPanel>

      <StackPanel Grid.Row="1" HorizontalAlignment="Center" VerticalAlignment="Center" MaxWidth="840" Margin="0,-20,0,0">
        <Border Width="104" Height="104" CornerRadius="52" Background="#12233E" BorderBrush="#2B4A76" BorderThickness="1.5" HorizontalAlignment="Center">
          <Viewbox Width="56" Height="56">
            <Canvas Width="32" Height="32">
              <Rectangle Canvas.Left="2.5" Canvas.Top="5.5" Width="27" Height="18" RadiusX="3.5" RadiusY="3.5" Stroke="#93C5FD" StrokeThickness="2.2" />
              <Line X1="12" Y1="27.5" X2="20" Y2="27.5" Stroke="#93C5FD" StrokeThickness="2.2" StrokeStartLineCap="Round" StrokeEndLineCap="Round" />
              <Line X1="16" Y1="23.5" X2="16" Y2="27.5" Stroke="#93C5FD" StrokeThickness="2.2" />
              <Ellipse Canvas.Left="13.8" Canvas.Top="12.3" Width="4.4" Height="4.4" Fill="#BFDBFE" />
              <Path Data="M 20.6,14.5 A 4.6,4.6 0 0 0 16,9.9" Stroke="#93C5FD" StrokeThickness="2" StrokeStartLineCap="Round" />
              <Path Data="M 11.4,14.5 A 4.6,4.6 0 0 1 16,9.9" Stroke="#60A5FA" StrokeThickness="2" StrokeStartLineCap="Round" Opacity="0.65" />
            </Canvas>
          </Viewbox>
        </Border>
        <TextBlock Text="Remote maintenance in progress" Foreground="#F8FAFC" FontSize="46" FontWeight="SemiBold" TextAlignment="Center" Margin="0,30,0,0" />
        <ProgressBar x:Name="Progress" Height="6" Width="460" Margin="0,26,0,0" IsIndeterminate="True" Foreground="#60A5FA" Background="#1E293B" BorderThickness="0" HorizontalAlignment="Center" />
        <TextBlock x:Name="Subtitle" Text="A support technician is working on your device." Foreground="#DBEAFE" FontSize="22" TextAlignment="Center" TextWrapping="Wrap" Margin="0,26,0,0" />
        <TextBlock Text="You may see the mouse move or windows open. That is the technician using remote support." Foreground="#94A3B8" FontSize="16" TextAlignment="Center" TextWrapping="Wrap" Margin="0,10,0,0" />
      </StackPanel>

      <Border Grid.Row="2" Background="#0E1A2F" BorderBrush="#243B5E" BorderThickness="1" CornerRadius="14" Padding="28,24">
        <StackPanel VerticalAlignment="Center">
          <TextBlock Text="This is a remote support session, not a Windows Update." Foreground="#F1F5F9" FontSize="18" FontWeight="SemiBold" TextWrapping="Wrap" />
          <TextBlock Text="Client Connect remote support stays active only while the technician is connected. Windows and your apps remain unlocked and usable. To stop the session at any time, click the red End remote support session button shown on your primary display." Foreground="#94A3B8" FontSize="14" TextWrapping="Wrap" Margin="0,8,0,0" />
        </StackPanel>
      </Border>
    </Grid>

    <!-- Tiny 1,2,3-colour marker used only by the startup BitBlt capture probe. -->
    <Canvas IsHitTestVisible="False">
      <Border x:Name="CaptureProbe" Canvas.Left="8" Canvas.Top="8" Width="6" Height="6" Background="#010203" />
    </Canvas>
  </Grid>
</Window>
'@

    $buttonXaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="Client Connect end remote support"
        WindowStyle="None" ResizeMode="NoResize" ShowInTaskbar="False"
        ShowActivated="False" Topmost="True" AllowsTransparency="False"
        WindowStartupLocation="Manual" Left="0" Top="0" Width="380" Height="68"
        Background="#B91C1C" Focusable="False" FontFamily="Segoe UI">
  <Button x:Name="EndButton" Content="End remote support session"
          Background="#DC2626" Foreground="#FFFFFF" BorderBrush="#F87171" BorderThickness="1"
          FontSize="17" FontWeight="SemiBold" Padding="18,12" Margin="3"
          Focusable="False" IsTabStop="False" Cursor="Hand">
    <Button.Template>
      <ControlTemplate TargetType="Button">
        <Border x:Name="Bd" Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}"
                BorderThickness="{TemplateBinding BorderThickness}" CornerRadius="9" Padding="{TemplateBinding Padding}">
          <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center" RecognizesAccessKey="False" />
        </Border>
        <ControlTemplate.Triggers>
          <Trigger Property="IsMouseOver" Value="True">
            <Setter TargetName="Bd" Property="Background" Value="#B91C1C" />
          </Trigger>
          <Trigger Property="IsPressed" Value="True">
            <Setter TargetName="Bd" Property="Background" Value="#991B1B" />
          </Trigger>
          <Trigger Property="IsEnabled" Value="False">
            <Setter TargetName="Bd" Property="Opacity" Value="0.55" />
          </Trigger>
        </ControlTemplate.Triggers>
      </ControlTemplate>
    </Button.Template>
  </Button>
</Window>
'@

    $script:Window = [Windows.Markup.XamlReader]::Parse($visualXaml)
    $script:ButtonWindow = [Windows.Markup.XamlReader]::Parse($buttonXaml)
    $script:Probe = $script:Window.FindName("CaptureProbe")
    $script:Subtitle = $script:Window.FindName("Subtitle")
    $script:EndButton = $script:ButtonWindow.FindName("EndButton")
    $script:VisualHwnd = [IntPtr]::Zero
    $script:ButtonHwnd = [IntPtr]::Zero
    $script:Closing = $false
    $script:AffinityOk = $false
    $script:ProbePassed = $false
    $script:ProbeAttempts = 0
    $script:ParentPid = $ParentPid
    $script:LeasePath = $LeasePath
    $script:EndRequestPath = $EndRequestPath
    $script:ReadyPath = $ReadyPath
    $script:Watchdog = $null
    $script:ProbeTimer = $null
    $script:App = $null
    $script:ButtonHook = $null

    function Remove-ReadyFile {
        try { Remove-Item -LiteralPath $script:ReadyPath -Force -ErrorAction SilentlyContinue } catch { }
    }

    function Touch-ReadyFile {
        try {
            $dir = Split-Path -Parent $script:ReadyPath
            if ($dir -and -not (Test-Path -LiteralPath $dir)) {
                New-Item -ItemType Directory -Force -Path $dir | Out-Null
            }
            [System.IO.File]::WriteAllText($script:ReadyPath, [string][DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())
        } catch {
            Write-OverlayLog "could not write ready marker: $($_.Exception.Message)"
        }
    }

    function Close-Overlay([string]$Reason) {
        if ($script:Closing) { return }
        $script:Closing = $true
        Write-OverlayLog "closing: $Reason"
        try { if ($script:Watchdog) { $script:Watchdog.Stop() } } catch { }
        try { if ($script:ProbeTimer) { $script:ProbeTimer.Stop() } } catch { }
        Remove-ReadyFile
        try { if ($script:ButtonWindow) { $script:ButtonWindow.Close() } } catch { }
        try { if ($script:Window) { $script:Window.Close() } } catch { }
        try { if ($script:App) { $script:App.Shutdown() } } catch { }
    }

    function Position-ButtonWindow {
        try {
            if ($script:ButtonHwnd -eq [IntPtr]::Zero) { return }
            $work = [ClientConnectNative+RECT]::new()
            if (-not [ClientConnectNative]::SystemParametersInfo(0x0030, 0, [ref]$work, 0)) { return }
            $rect = [ClientConnectNative+RECT]::new()
            if (-not [ClientConnectNative]::GetWindowRect($script:ButtonHwnd, [ref]$rect)) { return }
            $width = $rect.Right - $rect.Left
            $height = $rect.Bottom - $rect.Top
            if ($width -le 0 -or $height -le 0) { return }
            $x = [math]::Max($work.Left, $work.Right - $width - 32)
            $y = [math]::Max($work.Top, $work.Bottom - $height - 32)
            [void][ClientConnectNative]::SetWindowPos($script:ButtonHwnd, [IntPtr](-1), $x, $y, 0, 0,
                [uint32]($SwpNoSize -bor $SwpNoActivate))
        } catch {
            # Positioning is retried on the next watchdog tick.
        }
    }

    function Initialize-VisualWindow {
        try {
            $handle = [System.Windows.Interop.WindowInteropHelper]::new($script:Window).Handle
            $script:VisualHwnd = $handle

            $style = [ClientConnectNative]::GetWindowLongPtr($handle, $GwlExStyle).ToInt64()
            $style = ($style -bor $WsExLayered -bor $WsExTransparent -bor $WsExToolWindow -bor $WsExNoActivate) -band (-bnot $WsExAppWindow)
            [void][ClientConnectNative]::SetWindowLongPtr($handle, $GwlExStyle, [IntPtr][int64]$style)

            if (-not [ClientConnectNative]::SetLayeredWindowAttributes($handle, 0, 255, $LwaAlpha)) {
                $err = [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()
                Write-OverlayLog "SetLayeredWindowAttributes failed (error $err); refusing to show the overlay."
                [void]$script:Window.Dispatcher.BeginInvoke(
                    [System.Windows.Threading.DispatcherPriority]::Normal,
                    [Action]{ Close-Overlay "layer-style-failed" })
                return
            }

            if (-not [ClientConnectNative]::SetWindowDisplayAffinity($handle, [uint32]$WdaExcludeFromCapture)) {
                $err = [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()
                Write-OverlayLog "SetWindowDisplayAffinity failed on visual window (error $err); refusing to show the overlay."
                [void]$script:Window.Dispatcher.BeginInvoke(
                    [System.Windows.Threading.DispatcherPriority]::Normal,
                    [Action]{ Close-Overlay "visual-display-affinity-failed" })
                return
            }

            [void][ClientConnectNative]::SetWindowPos($handle, [IntPtr](-1), 0, 0, 0, 0,
                [uint32]($SwpNoMove -bor $SwpNoSize -bor $SwpNoActivate))
            Write-OverlayLog "visual window created with layered click-through and WDA_EXCLUDEFROMCAPTURE"
        } catch {
            Write-OverlayLog "visual initialization failed: $($_.Exception.Message)"
            [void]$script:Window.Dispatcher.BeginInvoke(
                [System.Windows.Threading.DispatcherPriority]::Normal,
                [Action]{ Close-Overlay "visual-init-failed" })
        }
    }

    function Initialize-ButtonWindow {
        try {
            $handle = [System.Windows.Interop.WindowInteropHelper]::new($script:ButtonWindow).Handle
            $script:ButtonHwnd = $handle

            $style = [ClientConnectNative]::GetWindowLongPtr($handle, $GwlExStyle).ToInt64()
            $style = ($style -bor $WsExToolWindow -bor $WsExNoActivate) -band (-bnot $WsExAppWindow)
            [void][ClientConnectNative]::SetWindowLongPtr($handle, $GwlExStyle, [IntPtr][int64]$style)

            if (-not [ClientConnectNative]::SetWindowDisplayAffinity($handle, [uint32]$WdaExcludeFromCapture)) {
                $err = [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()
                Write-OverlayLog "SetWindowDisplayAffinity failed on button window (error $err); refusing to show the overlay."
                [void]$script:ButtonWindow.Dispatcher.BeginInvoke(
                    [System.Windows.Threading.DispatcherPriority]::Normal,
                    [Action]{ Close-Overlay "button-display-affinity-failed" })
                return
            }

            $script:ButtonHook = [System.Windows.Interop.HwndSourceHook]{
                param([IntPtr]$hwnd, [int]$msg, [IntPtr]$wParam, [IntPtr]$lParam, [ref]$handled)
                if ($msg -eq 0x0021) {
                    # WM_MOUSEACTIVATE: let the user click End without stealing focus.
                    $handled.Value = $true
                    return [IntPtr]3
                }
                return [IntPtr]::Zero
            }
            $source = [System.Windows.Interop.HwndSource]::FromVisual($script:ButtonWindow)
            if ($source) { $source.AddHook($script:ButtonHook) }

            [void][ClientConnectNative]::SetWindowPos($handle, [IntPtr](-1), 0, 0, 0, 0,
                [uint32]($SwpNoMove -bor $SwpNoSize -bor $SwpNoActivate))
            Write-OverlayLog "button window created with WDA_EXCLUDEFROMCAPTURE"
        } catch {
            Write-OverlayLog "button initialization failed: $($_.Exception.Message)"
            [void]$script:ButtonWindow.Dispatcher.BeginInvoke(
                [System.Windows.Threading.DispatcherPriority]::Normal,
                [Action]{ Close-Overlay "button-init-failed" })
        }
    }

    $script:Window.add_SourceInitialized({ Initialize-VisualWindow })
    $script:ButtonWindow.add_SourceInitialized({ Initialize-ButtonWindow })

    $script:Window.add_Loaded({
        try {
            if ($script:VisualHwnd -eq [IntPtr]::Zero) { return }
            $vx = [ClientConnectNative]::GetSystemMetrics(76)
            $vy = [ClientConnectNative]::GetSystemMetrics(77)
            $vw = [ClientConnectNative]::GetSystemMetrics(78)
            $vh = [ClientConnectNative]::GetSystemMetrics(79)
            if ($vw -gt 0 -and $vh -gt 0) {
                [void][ClientConnectNative]::SetWindowPos($script:VisualHwnd, [IntPtr](-1), $vx, $vy, $vw, $vh,
                    [uint32]($SwpNoActivate -bor $SwpShowWindow))
            }
            if ($script:VisualHwnd -ne [IntPtr]::Zero) {
                [void][ClientConnectNative]::SetWindowPos($script:VisualHwnd, [IntPtr](-1), 0, 0, 0, 0,
                    [uint32]($SwpNoMove -bor $SwpNoSize -bor $SwpNoActivate))
            }
        } catch {
            Write-OverlayLog "visual load failed: $($_.Exception.Message)"
            Close-Overlay "visual-load-failed"
        }
    })

    $script:ButtonWindow.add_Loaded({
        try {
            Position-ButtonWindow
            if ($script:ButtonHwnd -ne [IntPtr]::Zero) {
                [void][ClientConnectNative]::SetWindowPos($script:ButtonHwnd, [IntPtr](-1), 0, 0, 0, 0,
                    [uint32]($SwpNoMove -bor $SwpNoSize -bor $SwpNoActivate))
            }
        } catch {
            Write-OverlayLog "button load failed: $($_.Exception.Message)"
            Close-Overlay "button-load-failed"
        }
    })

    $script:EndButton.add_Click({
        if ($script:Closing) { return }
        Write-OverlayLog "local user clicked End remote support session"
        try {
            $dir = Split-Path -Parent $script:EndRequestPath
            if ($dir -and -not (Test-Path -LiteralPath $dir)) {
                New-Item -ItemType Directory -Force -Path $dir | Out-Null
            }
            [System.IO.File]::WriteAllText($script:EndRequestPath, [string][DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())
            $script:EndButton.Content = "Ending remote support..."
            $script:EndButton.IsEnabled = $false
            $script:Subtitle.Text = "Ending the remote support session..."
        } catch {
            Write-OverlayLog "could not write end request: $($_.Exception.Message)"
        }
    })

    $script:Window.add_Closed({
        Remove-ReadyFile
        if (-not $script:Closing) {
            $script:Closing = $true
            try { if ($script:ButtonWindow) { $script:ButtonWindow.Close() } } catch { }
            try { if ($script:App) { $script:App.Shutdown() } } catch { }
        }
    })
    $script:ButtonWindow.add_Closed({
        if (-not $script:Closing) {
            $script:Closing = $true
            Remove-ReadyFile
            try { if ($script:Window) { $script:Window.Close() } } catch { }
            try { if ($script:App) { $script:App.Shutdown() } } catch { }
        }
    })

    function Get-CapturedProbeColor {
        $src = [IntPtr]::Zero
        $mem = [IntPtr]::Zero
        $bmp = [IntPtr]::Zero
        $old = [IntPtr]::Zero
        try {
            if ($null -eq $script:Probe -or $script:Probe.ActualWidth -le 0 -or $script:Probe.ActualHeight -le 0) {
                return $null
            }
            $point = $script:Probe.PointToScreen([System.Windows.Point]::new($script:Probe.ActualWidth / 2, $script:Probe.ActualHeight / 2))
            $x = [int][math]::Round($point.X)
            $y = [int][math]::Round($point.Y)

            $src = [ClientConnectNative]::GetDC([IntPtr]::Zero)
            if ($src -eq [IntPtr]::Zero) { return $null }
            $mem = [ClientConnectNative]::CreateCompatibleDC($src)
            if ($mem -eq [IntPtr]::Zero) { return $null }
            $bmp = [ClientConnectNative]::CreateCompatibleBitmap($src, 1, 1)
            if ($bmp -eq [IntPtr]::Zero) { return $null }
            $old = [ClientConnectNative]::SelectObject($mem, $bmp)
            # BitBlt from the screen DC is the Windows capture path used by MeshAgent KVM.
            if (-not [ClientConnectNative]::BitBlt($mem, 0, 0, 1, 1, $src, $x, $y, [uint32]0x40CC0020)) {
                return $null
            }
            return [uint32][ClientConnectNative]::GetPixel($mem, 0, 0)
        } catch {
            return $null
        } finally {
            try { if ($old -ne [IntPtr]::Zero -and $mem -ne [IntPtr]::Zero) { [void][ClientConnectNative]::SelectObject($mem, $old) } } catch { }
            try { if ($bmp -ne [IntPtr]::Zero) { [void][ClientConnectNative]::DeleteObject($bmp) } } catch { }
            try { if ($mem -ne [IntPtr]::Zero) { [void][ClientConnectNative]::DeleteDC($mem) } } catch { }
            try { if ($src -ne [IntPtr]::Zero) { [void][ClientConnectNative]::ReleaseDC([IntPtr]::Zero, $src) } } catch { }
        }
    }

    $script:ProbeTimer = New-Object System.Windows.Threading.DispatcherTimer
    $script:ProbeTimer.Interval = [TimeSpan]::FromMilliseconds(400)
    $script:ProbeTimer.add_Tick({
        if ($script:Closing -or $script:ProbePassed) { return }
        $script:ProbeAttempts++
        $color = Get-CapturedProbeColor
        if ($null -eq $color) {
            if ($script:ProbeAttempts -ge 10) {
                Write-OverlayLog "capture probe could not read the screen; refusing to show an unverified overlay."
                Close-Overlay "capture-probe-unavailable"
            }
            return
        }
        if ([uint32]$color -eq $ProbeMarkerColor) {
            Write-OverlayLog "capture probe saw the overlay marker in screen capture (0x$($color.ToString('X8'))); refusing to show a capturable overlay."
            Close-Overlay "capture-probe-detected-overlay"
            return
        }
        if ([uint32]$color -eq 0) {
            Write-OverlayLog "capture probe returned black; cannot verify capture exclusion (possible WDA_MONITOR fallback); refusing to show the overlay."
            Close-Overlay "capture-probe-black"
            return
        }
        $script:ProbePassed = $true
        $script:ProbeTimer.Stop()
        Touch-ReadyFile
        Write-OverlayLog "capture probe passed (sampled 0x$($color.ToString('X8'))); overlay marked ready"
    })

    $script:Watchdog = New-Object System.Windows.Threading.DispatcherTimer
    $script:Watchdog.Interval = [TimeSpan]::FromMilliseconds(1000)
    $script:Watchdog.add_Tick({
        if ($script:Closing) { return }

        if ($script:ParentPid -gt 0) {
            try {
                if (-not (Get-Process -Id $script:ParentPid -ErrorAction SilentlyContinue)) {
                    Close-Overlay "companion process exited"
                    return
                }
            } catch {
                Close-Overlay "parent check failed"
                return
            }
        }

        try {
            if (-not (Test-Path -LiteralPath $script:LeasePath)) {
                Close-Overlay "lease missing"
                return
            }
            $stampText = (Get-Content -LiteralPath $script:LeasePath -Raw -ErrorAction Stop).Trim()
            [long]$stamp = 0
            if (-not [long]::TryParse($stampText, [ref]$stamp)) {
                Close-Overlay "lease unreadable"
                return
            }
            $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
            if ($now - $stamp -gt $LeaseStaleMs) {
                Close-Overlay "lease expired"
                return
            }
        } catch {
            Close-Overlay "lease check failed"
            return
        }

        if ($script:ProbePassed) { Touch-ReadyFile }

        try {
            if ($script:VisualHwnd -ne [IntPtr]::Zero) {
                [void][ClientConnectNative]::SetWindowPos($script:VisualHwnd, [IntPtr](-1), 0, 0, 0, 0,
                    [uint32]($SwpNoMove -bor $SwpNoSize -bor $SwpNoActivate))
            }
            Position-ButtonWindow
            if ($script:ButtonHwnd -ne [IntPtr]::Zero) {
                [void][ClientConnectNative]::SetWindowPos($script:ButtonHwnd, [IntPtr](-1), 0, 0, 0, 0,
                    [uint32]($SwpNoMove -bor $SwpNoSize -bor $SwpNoActivate))
            }
        } catch {
            # Topmost reassertion is best effort; the next tick retries.
        }
    })

    $script:App = New-Object System.Windows.Application
    $script:App.ShutdownMode = [System.Windows.ShutdownMode]::OnExplicitShutdown
    $script:App.add_DispatcherUnhandledException({
        param($sender, $eventArgs)
        Write-OverlayLog "unhandled UI exception: $($eventArgs.Exception.Message)"
        $eventArgs.Handled = $true
        Close-Overlay "ui-error"
    })

    Write-OverlayLog "starting overlay windows (parent $ParentPid)"
    $script:Window.Show()
    $script:ButtonWindow.Show()
    $script:Watchdog.Start()
    $script:ProbeTimer.Start()
    [void]$script:App.Run()
    Remove-ReadyFile
    Write-OverlayLog "exiting"
    exit 0
} catch {
    try { Remove-Item -LiteralPath $ReadyPath -Force -ErrorAction SilentlyContinue } catch { }
    Write-OverlayLog "fatal: $($_.Exception.Message)"
    exit 1
}
