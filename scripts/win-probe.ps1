# Native checks on the stripe window (`npm run e2e`). Prints one JSON object.
#   -Hwnd  the stripe's window handle (decimal)
#   -X -Y  a point inside the stripe, in physical screen pixels
param([Parameter(Mandatory = $true)][string]$Hwnd, [int]$X, [int]$Y)

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class TtProbe {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr ctx);
  [DllImport("user32.dll")] public static extern bool GetWindowDisplayAffinity(IntPtr hWnd, out uint affinity);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] public static extern IntPtr GetWindowLongPtr(IntPtr hWnd, int index);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hWnd, uint flags);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder s, int n);
}
'@

# Per-monitor DPI aware v2, so rectangles and points are in physical pixels.
[void][TtProbe]::SetThreadDpiAwarenessContext([IntPtr]::new(-4))
$h = [IntPtr]::new([Int64]$Hwnd)

$aff = [uint32]0
$affOk = [TtProbe]::GetWindowDisplayAffinity($h, [ref]$aff)
$ex = [TtProbe]::GetWindowLongPtr($h, -20).ToInt64()   # GWL_EXSTYLE
$r = New-Object TtProbe+RECT
[void][TtProbe]::GetWindowRect($h, [ref]$r)
$pt = New-Object TtProbe+POINT
$pt.X = $X
$pt.Y = $Y
$hit = [TtProbe]::WindowFromPoint($pt)
$hitRoot = [TtProbe]::GetAncestor($hit, 2)             # GA_ROOT
$cls = New-Object System.Text.StringBuilder 256
[void][TtProbe]::GetClassName($hitRoot, $cls, 256)

[ordered]@{
  affinity            = if ($affOk) { '0x{0:X}' -f $aff } else { 'error' }
  excludedFromCapture = ($affOk -and $aff -eq 0x11)      # WDA_EXCLUDEFROMCAPTURE
  style               = '0x{0:X}' -f [TtProbe]::GetWindowLongPtr($h, -16).ToInt64()   # GWL_STYLE
  exStyle             = '0x{0:X}' -f $ex
  topmost             = [bool]($ex -band 0x8)
  transparent         = [bool]($ex -band 0x20)
  toolWindow          = [bool]($ex -band 0x80)
  layered             = [bool]($ex -band 0x80000)
  noActivate          = [bool]($ex -band 0x8000000)
  visible             = [TtProbe]::IsWindowVisible($h)
  rect                = [ordered]@{ left = $r.Left; top = $r.Top; right = $r.Right; bottom = $r.Bottom }
  point               = [ordered]@{ x = $X; y = $Y }
  hitIsStripe         = ($hitRoot -eq $h)
  hitClass            = $cls.ToString()
  foregroundIsStripe  = ([TtProbe]::GetForegroundWindow() -eq $h)
} | ConvertTo-Json -Compress
