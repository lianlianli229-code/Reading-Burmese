param(
    [switch]$CheckOnly
)

$ErrorActionPreference = "Stop"

Add-Type -AssemblyName PresentationFramework
Add-Type -AssemblyName PresentationCore
Add-Type -AssemblyName WindowsBase
Add-Type -AssemblyName System.Xaml
Add-Type -AssemblyName System.Web.Extensions
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

$sourceCode = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Markup;
using System.Windows.Media;
using System.Windows.Shapes;
using Microsoft.Win32;

namespace DaVinciMyanmarTts
{
    public class BridgeWindow : Window
    {
        private const int WM_CLIPBOARDUPDATE = 0x031D;
        private const int WM_HOTKEY = 0x0312;

        private const uint MOD_ALT = 0x0001;
        private const uint MOD_NOREPEAT = 0x4000;

        private const int HK_REREAD = 1;
        private const int HK_STOP = 2;
        private const int HK_VOICE = 3;
        private const int HK_TOGGLE = 4;
        private const int HK_PREV = 5;
        private const int HK_NEXT = 6;

        private const uint VK_R = 0x52;
        private const uint VK_S = 0x53;
        private const uint VK_V = 0x56;
        private const uint VK_P = 0x50;
        private const uint VK_OEM_4 = 0xDB; // '['
        private const uint VK_OEM_6 = 0xDD; // ']'

        private const int WH_MOUSE_LL = 14;
        private const int WM_LBUTTONDOWN = 0x0201;
        private const int WM_LBUTTONUP = 0x0202;
        private const int WM_RBUTTONDOWN = 0x0204;
        private const uint LLMHF_INJECTED = 0x00000001;
        private const uint GA_ROOT = 2;

        private const int VK_MENU = 0x12;
        private const ushort VK_LMENU = 0xA4;
        private const ushort VK_RMENU = 0xA5;
        private const ushort VK_CONTROL = 0x11;
        private const ushort VK_A = 0x41;
        private const ushort VK_C = 0x43;

        private const uint INPUT_MOUSE = 0;
        private const uint INPUT_KEYBOARD = 1;
        private const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
        private const uint MOUSEEVENTF_LEFTUP = 0x0004;
        private const uint KEYEVENTF_KEYUP = 0x0002;

        private delegate IntPtr LowLevelMouseProc(int nCode, IntPtr wParam, IntPtr lParam);

        [StructLayout(LayoutKind.Sequential)]
        private struct POINT
        {
            public int X;
            public int Y;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct RECT
        {
            public int Left;
            public int Top;
            public int Right;
            public int Bottom;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct MSLLHOOKSTRUCT
        {
            public POINT pt;
            public uint mouseData;
            public uint flags;
            public uint time;
            public IntPtr dwExtraInfo;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct MOUSEINPUT
        {
            public int dx;
            public int dy;
            public uint mouseData;
            public uint dwFlags;
            public uint time;
            public IntPtr dwExtraInfo;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct KEYBDINPUT
        {
            public ushort wVk;
            public ushort wScan;
            public uint dwFlags;
            public uint time;
            public IntPtr dwExtraInfo;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct HARDWAREINPUT
        {
            public uint uMsg;
            public ushort wParamL;
            public ushort wParamH;
        }

        [StructLayout(LayoutKind.Explicit)]
        private struct INPUTUNION
        {
            [FieldOffset(0)] public MOUSEINPUT mi;
            [FieldOffset(0)] public KEYBDINPUT ki;
            [FieldOffset(0)] public HARDWAREINPUT hi;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct INPUT
        {
            public uint type;
            public INPUTUNION u;
        }

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool AddClipboardFormatListener(IntPtr hwnd);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool RemoveClipboardFormatListener(IntPtr hwnd);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool UnregisterHotKey(IntPtr hWnd, int id);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern IntPtr SetWindowsHookEx(int idHook, LowLevelMouseProc lpfn, IntPtr hMod, uint dwThreadId);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool UnhookWindowsHookEx(IntPtr hhk);

        [DllImport("user32.dll")]
        private static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);

        [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
        private static extern IntPtr GetModuleHandle(string lpModuleName);

        [DllImport("user32.dll")]
        private static extern short GetAsyncKeyState(int vKey);

        [DllImport("user32.dll")]
        private static extern bool GetCursorPos(out POINT lpPoint);

        [DllImport("user32.dll")]
        private static extern bool SetCursorPos(int X, int Y);

        [DllImport("user32.dll")]
        private static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

        [DllImport("user32.dll")]
        private static extern IntPtr WindowFromPoint(POINT Point);

        [DllImport("user32.dll")]
        private static extern IntPtr GetAncestor(IntPtr hwnd, uint gaFlags);

        [DllImport("user32.dll")]
        private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

        [DllImport("user32.dll")]
        private static extern uint GetClipboardSequenceNumber();

        [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
        private static extern uint RegisterClipboardFormat(string lpszFormat);

        [DllImport("user32.dll")]
        private static extern bool IsClipboardFormatAvailable(uint format);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

        private static readonly Regex _myanmarRegex = new Regex("[\u1000-\u109F\uAA60-\uAA7F\uA9E0-\uA9FF]");
        private static readonly uint _fmtClipboardViewerIgnore = RegisterClipboardFormat("ClipboardViewerIgnore");
        private static readonly uint _fmtExcludeMonitor = RegisterClipboardFormat("ExcludeClipboardContentFromMonitorProcessing");

        private readonly object _outLock = new object();
        private readonly JavaScriptSerializer _json = new JavaScriptSerializer();
        private readonly MediaPlayer _player = new MediaPlayer();

        private IntPtr _hwnd = IntPtr.Zero;
        private HwndSource _hwndSource = null;
        private bool _clipboardListenerAdded = false;
        private readonly List<int> _registeredHotkeys = new List<int>();
        private IntPtr _mouseHook = IntPtr.Zero;
        private LowLevelMouseProc _mouseProc = null;

        private int _currentPlayId = 0;
        private bool _updatingUi = false;
        private string _lastClipText = "";
        private int _lastClipTick = 0;
        private string _ignoreClipText = null;
        private int _ignoreClipUntilTick = 0;
        private string _lastSrtDir = "";

        // Alt+点击字幕格自动读状态
        private bool _altClickEnabled = true;
        private bool _onlyMyanmar = true;
        private bool _inspectorCalibrated = false;
        private int _inspectorX = 0;
        private int _inspectorY = 0;
        private volatile bool _calibrating = false;
        private int _calibrateStartTick = 0;
        private volatile bool _capturingFromResolve = false;
        private bool _altDownPending = false;
        private int _altDownX = 0;
        private int _altDownY = 0;
        private int _altDownTick = 0;

        // UI Controls
        private Ellipse _statusDot;
        private TextBlock _statusLabel;
        private Button _voiceBtn;
        private ComboBox _rateCombo;
        private CheckBox _topMostCheck;
        private Button _calibrateBtn;
        private CheckBox _altClickCheck;
        private TextBlock _calibrateStatusLabel;
        private Button _loadSrtBtn;
        private Button _prevCueBtn;
        private Button _nextCueBtn;
        private Button _clearSrtBtn;
        private TextBlock _srtStatusLabel;
        private ProgressBar _srtProgressBar;
        private TextBox _subtitleBox;
        private TextBlock _translationMetaLabel;
        private Button _copyTransBtn;
        private TextBox _translationBox;
        private Button _rereadBtn;
        private Button _stopBtn;
        private Button _toggleBtn;
        private CheckBox _translateCheck;
        private CheckBox _onlyMyanmarCheck;
        private Slider _volumeSlider;
        private TextBlock _volumeLabel;
        private TextBlock _detailLabel;

        private readonly string[] _rateValues = new string[] { "-25%", "-15%", "+0%", "+15%", "+30%" };
        private readonly string[] _rateLabels = new string[] { "0.75x", "0.85x", "1.0x", "1.15x", "1.3x" };

        public BridgeWindow()
        {
            _json.MaxJsonLength = 262144;
            Title = "达芬奇 · 缅甸语字幕朗读 & 中文翻译器";
            Width = 516;
            Height = 388;
            MinWidth = 484;
            MinHeight = 356;
            ResizeMode = ResizeMode.CanResize;
            WindowStartupLocation = WindowStartupLocation.Manual;
            Topmost = true;
            AllowDrop = true;
            Background = BrushFromHex("#1A1B1F");
            Foreground = BrushFromHex("#E6E8EE");
            FontFamily = new FontFamily("Microsoft YaHei UI, Segoe UI");

            // 默认停靠在屏幕右下角附近，不挡达芬奇中央画面
            Rect workArea = SystemParameters.WorkArea;
            Left = Math.Max(20, workArea.Right - Width - 24);
            Top = Math.Max(20, workArea.Bottom - Height - 32);

            BuildUi();
            SetupMediaPlayer();

            PreviewDragOver += OnWindowPreviewDragOver;
            PreviewDrop += OnWindowPreviewDrop;
            SourceInitialized += OnSourceInitialized;
            Closed += OnWindowClosed;
        }

        private static SolidColorBrush BrushFromHex(string hex)
        {
            return (SolidColorBrush)(new BrushConverter().ConvertFromString(hex));
        }

        private static ControlTemplate _darkButtonTemplate = null;

        private static ControlTemplate GetDarkButtonTemplate()
        {
            if (_darkButtonTemplate == null)
            {
                string xaml =
                    "<ControlTemplate xmlns='http://schemas.microsoft.com/winfx/2006/xaml/presentation' xmlns:x='http://schemas.microsoft.com/winfx/2006/xaml' TargetType='Button'>" +
                    "  <Border x:Name='bd' Background='{TemplateBinding Background}' BorderBrush='{TemplateBinding BorderBrush}' BorderThickness='{TemplateBinding BorderThickness}' CornerRadius='4' Padding='{TemplateBinding Padding}'>" +
                    "    <ContentPresenter HorizontalAlignment='Center' VerticalAlignment='Center' />" +
                    "  </Border>" +
                    "  <ControlTemplate.Triggers>" +
                    "    <Trigger Property='IsMouseOver' Value='True'><Setter TargetName='bd' Property='Opacity' Value='0.86' /></Trigger>" +
                    "    <Trigger Property='IsPressed' Value='True'><Setter TargetName='bd' Property='Opacity' Value='0.72' /></Trigger>" +
                    "  </ControlTemplate.Triggers>" +
                    "</ControlTemplate>";
                _darkButtonTemplate = (ControlTemplate)XamlReader.Parse(xaml);
            }
            return _darkButtonTemplate;
        }

        private Button MakeButton(string text, string bgHex, string fgHex, double minWidth)
        {
            Button btn = new Button();
            btn.Content = text;
            btn.MinWidth = minWidth;
            btn.Height = 28;
            btn.Padding = new Thickness(10, 0, 10, 0);
            btn.Margin = new Thickness(0, 0, 6, 0);
            btn.Background = BrushFromHex(bgHex);
            btn.Foreground = BrushFromHex(fgHex);
            btn.BorderBrush = BrushFromHex("#3A3D47");
            btn.BorderThickness = new Thickness(1);
            btn.Template = GetDarkButtonTemplate();
            btn.Cursor = Cursors.Hand;
            btn.FontSize = 12;
            return btn;
        }

        private void BuildUi()
        {
            Grid root = new Grid();
            root.Margin = new Thickness(12, 10, 12, 10);
            root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            root.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1.1, GridUnitType.Star) });
            root.RowDefinitions.Add(new RowDefinition { Height = new GridLength(0.95, GridUnitType.Star) });
            root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

            // Row 0: 状态栏 + 语音 + 语速 + 置顶
            DockPanel topBar = new DockPanel();
            topBar.LastChildFill = false;
            topBar.Margin = new Thickness(0, 0, 0, 8);

            StackPanel statusPanel = new StackPanel();
            statusPanel.Orientation = Orientation.Horizontal;
            statusPanel.VerticalAlignment = VerticalAlignment.Center;

            _statusDot = new Ellipse();
            _statusDot.Width = 9;
            _statusDot.Height = 9;
            _statusDot.Fill = BrushFromHex("#22C55E");
            _statusDot.Margin = new Thickness(0, 0, 6, 0);
            statusPanel.Children.Add(_statusDot);

            _statusLabel = new TextBlock();
            _statusLabel.Text = "初始化中...";
            _statusLabel.FontWeight = FontWeights.SemiBold;
            _statusLabel.FontSize = 12.5;
            _statusLabel.Foreground = BrushFromHex("#F1F3F7");
            statusPanel.Children.Add(_statusLabel);

            DockPanel.SetDock(statusPanel, Dock.Left);
            topBar.Children.Add(statusPanel);

            StackPanel rightTools = new StackPanel();
            rightTools.Orientation = Orientation.Horizontal;
            rightTools.VerticalAlignment = VerticalAlignment.Center;

            _voiceBtn = MakeButton("女声 (Nilar)", "#2A2D36", "#E6E8EE", 86);
            _voiceBtn.Height = 25;
            _voiceBtn.ToolTip = "点击或按 Alt+V 切换女声/男声";
            _voiceBtn.Click += (s, e) =>
            {
                if (!_updatingUi) EmitSimple("toggle_voice");
            };
            rightTools.Children.Add(_voiceBtn);

            _rateCombo = new ComboBox();
            _rateCombo.Width = 64;
            _rateCombo.Height = 25;
            _rateCombo.Margin = new Thickness(0, 0, 8, 0);
            _rateCombo.FontSize = 12;
            _rateCombo.ToolTip = "调节缅甸语朗读语速";
            for (int i = 0; i < _rateLabels.Length; i++)
            {
                _rateCombo.Items.Add(_rateLabels[i]);
            }
            _rateCombo.SelectedIndex = 2;
            _rateCombo.SelectionChanged += (s, e) =>
            {
                if (_updatingUi) return;
                int idx = _rateCombo.SelectedIndex;
                if (idx >= 0 && idx < _rateValues.Length)
                {
                    Dictionary<string, object> payload = new Dictionary<string, object>();
                    payload["type"] = "set_rate";
                    payload["rate"] = _rateValues[idx];
                    Emit(payload);
                }
            };
            rightTools.Children.Add(_rateCombo);

            _topMostCheck = new CheckBox();
            _topMostCheck.Content = "置顶";
            _topMostCheck.IsChecked = true;
            _topMostCheck.Foreground = BrushFromHex("#C7CBD6");
            _topMostCheck.VerticalAlignment = VerticalAlignment.Center;
            _topMostCheck.FontSize = 12;
            _topMostCheck.Checked += (s, e) => OnTopMostChanged(true);
            _topMostCheck.Unchecked += (s, e) => OnTopMostChanged(false);
            rightTools.Children.Add(_topMostCheck);

            DockPanel.SetDock(rightTools, Dock.Right);
            topBar.Children.Add(rightTools);

            Grid.SetRow(topBar, 0);
            root.Children.Add(topBar);

            // Row 1: 达芬奇时间线 Alt+点击字幕格直读条
            Border altBarBorder = new Border();
            altBarBorder.Background = BrushFromHex("#21242D");
            altBarBorder.BorderBrush = BrushFromHex("#333847");
            altBarBorder.BorderThickness = new Thickness(1);
            altBarBorder.CornerRadius = new CornerRadius(5);
            altBarBorder.Padding = new Thickness(6, 4, 8, 4);
            altBarBorder.Margin = new Thickness(0, 0, 0, 6);

            DockPanel altBar = new DockPanel();
            altBar.LastChildFill = true;

            StackPanel altLeft = new StackPanel();
            altLeft.Orientation = Orientation.Horizontal;
            altLeft.VerticalAlignment = VerticalAlignment.Center;

            _calibrateBtn = MakeButton("🎯 定位字幕框", "#3A2D4F", "#EFE6FF", 94);
            _calibrateBtn.Height = 24;
            _calibrateBtn.FontSize = 11.5;
            _calibrateBtn.Padding = new Thickness(7, 0, 7, 0);
            _calibrateBtn.ToolTip = "点此按钮后，去达芬奇右侧【检查器 → 字幕】输入框点一下左键即可记住位置（仅需标定一次）";
            _calibrateBtn.Click += (s, e) => BeginCalibration();
            altLeft.Children.Add(_calibrateBtn);

            _altClickCheck = new CheckBox();
            _altClickCheck.Content = "Alt+点读";
            _altClickCheck.IsChecked = true;
            _altClickCheck.Foreground = BrushFromHex("#D8B4FE");
            _altClickCheck.VerticalAlignment = VerticalAlignment.Center;
            _altClickCheck.Margin = new Thickness(2, 0, 8, 0);
            _altClickCheck.FontSize = 11.5;
            _altClickCheck.ToolTip = "勾选后，在达芬奇时间线按住 Alt 单击任意字幕格即可自动朗读并翻译（不影响 Alt+拖动复制）";
            _altClickCheck.Checked += (s, e) => OnAltClickChanged(true);
            _altClickCheck.Unchecked += (s, e) => OnAltClickChanged(false);
            altLeft.Children.Add(_altClickCheck);

            DockPanel.SetDock(altLeft, Dock.Left);
            altBar.Children.Add(altLeft);

            _calibrateStatusLabel = new TextBlock();
            _calibrateStatusLabel.Text = "未定位：先点左侧按钮，再去检查器字幕框点一下";
            _calibrateStatusLabel.FontSize = 11;
            _calibrateStatusLabel.Foreground = BrushFromHex("#FBBF24");
            _calibrateStatusLabel.VerticalAlignment = VerticalAlignment.Center;
            _calibrateStatusLabel.TextTrimming = TextTrimming.CharacterEllipsis;
            altBar.Children.Add(_calibrateStatusLabel);

            altBarBorder.Child = altBar;
            Grid.SetRow(altBarBorder, 1);
            root.Children.Add(altBarBorder);

            // Row 2: SRT 整本预加载加速条（支持点击导入与拖拽 .srt/.txt）
            Border srtBarBorder = new Border();
            srtBarBorder.Background = BrushFromHex("#22242C");
            srtBarBorder.BorderBrush = BrushFromHex("#333642");
            srtBarBorder.BorderThickness = new Thickness(1);
            srtBarBorder.CornerRadius = new CornerRadius(5);
            srtBarBorder.Padding = new Thickness(6, 4, 6, 4);
            srtBarBorder.Margin = new Thickness(0, 0, 0, 8);

            DockPanel srtBar = new DockPanel();
            srtBar.LastChildFill = true;

            StackPanel srtLeft = new StackPanel();
            srtLeft.Orientation = Orientation.Horizontal;
            srtLeft.VerticalAlignment = VerticalAlignment.Center;

            _loadSrtBtn = MakeButton("📂 预加载SRT", "#2C3E55", "#E8F1FF", 88);
            _loadSrtBtn.Height = 24;
            _loadSrtBtn.FontSize = 11.5;
            _loadSrtBtn.Padding = new Thickness(7, 0, 7, 0);
            _loadSrtBtn.ToolTip = "导入 .srt 或 .txt 字幕文件后台预合成，实现 0ms 秒播（也支持直接把文件拖进窗口）";
            _loadSrtBtn.Click += (s, e) => OpenSrtDialog();
            srtLeft.Children.Add(_loadSrtBtn);

            _prevCueBtn = MakeButton("◀", "#2B2E38", "#C7CBD6", 26);
            _prevCueBtn.Height = 24;
            _prevCueBtn.Padding = new Thickness(0);
            _prevCueBtn.Margin = new Thickness(0, 0, 3, 0);
            _prevCueBtn.IsEnabled = false;
            _prevCueBtn.Opacity = 0.45;
            _prevCueBtn.ToolTip = "上一句 SRT 字幕 (Alt+[)";
            _prevCueBtn.Click += (s, e) => EmitSimple("srt_prev");
            srtLeft.Children.Add(_prevCueBtn);

            _nextCueBtn = MakeButton("▶", "#2B2E38", "#C7CBD6", 26);
            _nextCueBtn.Height = 24;
            _nextCueBtn.Padding = new Thickness(0);
            _nextCueBtn.Margin = new Thickness(0, 0, 8, 0);
            _nextCueBtn.IsEnabled = false;
            _nextCueBtn.Opacity = 0.45;
            _nextCueBtn.ToolTip = "下一句 SRT 字幕 (Alt+])";
            _nextCueBtn.Click += (s, e) => EmitSimple("srt_next");
            srtLeft.Children.Add(_nextCueBtn);

            DockPanel.SetDock(srtLeft, Dock.Left);
            srtBar.Children.Add(srtLeft);

            _clearSrtBtn = MakeButton("×", "#2B2E38", "#9CA3AF", 22);
            _clearSrtBtn.Height = 22;
            _clearSrtBtn.Padding = new Thickness(0);
            _clearSrtBtn.Margin = new Thickness(6, 0, 0, 0);
            _clearSrtBtn.Visibility = Visibility.Collapsed;
            _clearSrtBtn.ToolTip = "清除当前 SRT 预加载队列";
            _clearSrtBtn.Click += (s, e) => EmitSimple("clear_srt");
            DockPanel.SetDock(_clearSrtBtn, Dock.Right);
            srtBar.Children.Add(_clearSrtBtn);

            StackPanel srtProgressStack = new StackPanel();
            srtProgressStack.VerticalAlignment = VerticalAlignment.Center;

            _srtStatusLabel = new TextBlock();
            _srtStatusLabel.Text = "拖入或导入 .srt 整本预加载 → 0ms 秒播";
            _srtStatusLabel.FontSize = 11;
            _srtStatusLabel.Foreground = BrushFromHex("#A5B4CC");
            _srtStatusLabel.TextTrimming = TextTrimming.CharacterEllipsis;
            srtProgressStack.Children.Add(_srtStatusLabel);

            _srtProgressBar = new ProgressBar();
            _srtProgressBar.Height = 4;
            _srtProgressBar.Minimum = 0;
            _srtProgressBar.Maximum = 100;
            _srtProgressBar.Value = 0;
            _srtProgressBar.Margin = new Thickness(0, 3, 0, 0);
            _srtProgressBar.Background = BrushFromHex("#14161C");
            _srtProgressBar.Foreground = BrushFromHex("#22C55E");
            _srtProgressBar.BorderThickness = new Thickness(0);
            _srtProgressBar.Visibility = Visibility.Collapsed;
            srtProgressStack.Children.Add(_srtProgressBar);

            srtBar.Children.Add(srtProgressStack);
            srtBarBorder.Child = srtBar;
            Grid.SetRow(srtBarBorder, 2);
            root.Children.Add(srtBarBorder);

            // Row 3: 缅甸语字幕显示与快速编辑区
            Border boxBorder = new Border();
            boxBorder.Background = BrushFromHex("#121317");
            boxBorder.BorderBrush = BrushFromHex("#333642");
            boxBorder.BorderThickness = new Thickness(1);
            boxBorder.CornerRadius = new CornerRadius(5);
            boxBorder.Margin = new Thickness(0, 0, 0, 8);

            _subtitleBox = new TextBox();
            _subtitleBox.Background = Brushes.Transparent;
            _subtitleBox.Foreground = BrushFromHex("#F5F7FA");
            _subtitleBox.CaretBrush = BrushFromHex("#E06C4F");
            _subtitleBox.BorderThickness = new Thickness(0);
            _subtitleBox.Padding = new Thickness(8, 6, 8, 6);
            _subtitleBox.FontFamily = new FontFamily("Myanmar Text, Padauk, Microsoft YaHei UI, Segoe UI");
            _subtitleBox.FontSize = 15;
            _subtitleBox.TextWrapping = TextWrapping.Wrap;
            _subtitleBox.AcceptsReturn = true;
            _subtitleBox.VerticalScrollBarVisibility = ScrollBarVisibility.Auto;
            _subtitleBox.ToolTip = "在达芬奇字幕面板按 Ctrl+C 自动显示并朗读；也可直接粘贴后按 Ctrl+Enter 朗读";
            _subtitleBox.KeyDown += (s, e) =>
            {
                if (e.Key == Key.Enter && (Keyboard.Modifiers & ModifierKeys.Control) == ModifierKeys.Control)
                {
                    e.Handled = true;
                    Dictionary<string, object> payload = new Dictionary<string, object>();
                    payload["type"] = "speak_manual";
                    payload["text"] = _subtitleBox.Text;
                    Emit(payload);
                }
            };

            boxBorder.Child = _subtitleBox;
            Grid.SetRow(boxBorder, 3);
            root.Children.Add(boxBorder);

            // Row 4: 简体中文实时译文对照区
            Border transBorder = new Border();
            transBorder.Background = BrushFromHex("#14161C");
            transBorder.BorderBrush = BrushFromHex("#2E3340");
            transBorder.BorderThickness = new Thickness(1);
            transBorder.CornerRadius = new CornerRadius(5);
            transBorder.Margin = new Thickness(0, 0, 0, 8);

            Grid transGrid = new Grid();
            transGrid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            transGrid.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });

            DockPanel transHeader = new DockPanel();
            transHeader.LastChildFill = false;
            transHeader.Margin = new Thickness(8, 4, 6, 0);

            StackPanel transTitlePanel = new StackPanel();
            transTitlePanel.Orientation = Orientation.Horizontal;
            transTitlePanel.VerticalAlignment = VerticalAlignment.Center;

            TextBlock transTitle = new TextBlock();
            transTitle.Text = "中文译文";
            transTitle.FontSize = 11;
            transTitle.FontWeight = FontWeights.SemiBold;
            transTitle.Foreground = BrushFromHex("#E6B86A");
            transTitle.Margin = new Thickness(0, 0, 6, 0);
            transTitlePanel.Children.Add(transTitle);

            _translationMetaLabel = new TextBlock();
            _translationMetaLabel.Text = "就绪";
            _translationMetaLabel.FontSize = 10.5;
            _translationMetaLabel.Foreground = BrushFromHex("#7E8696");
            transTitlePanel.Children.Add(_translationMetaLabel);

            DockPanel.SetDock(transTitlePanel, Dock.Left);
            transHeader.Children.Add(transTitlePanel);

            _copyTransBtn = MakeButton("复制译文", "#232630", "#C7CBD6", 62);
            _copyTransBtn.Height = 20;
            _copyTransBtn.FontSize = 10.5;
            _copyTransBtn.Padding = new Thickness(6, 0, 6, 0);
            _copyTransBtn.Margin = new Thickness(0);
            _copyTransBtn.ToolTip = "复制中文译文到剪贴板（不会触发自我朗读）";
            _copyTransBtn.Click += (s, e) => CopyTranslationSafely();
            DockPanel.SetDock(_copyTransBtn, Dock.Right);
            transHeader.Children.Add(_copyTransBtn);

            Grid.SetRow(transHeader, 0);
            transGrid.Children.Add(transHeader);

            _translationBox = new TextBox();
            _translationBox.IsReadOnly = true;
            _translationBox.Background = Brushes.Transparent;
            _translationBox.Foreground = BrushFromHex("#F5DFA8");
            _translationBox.BorderThickness = new Thickness(0);
            _translationBox.Padding = new Thickness(8, 3, 8, 6);
            _translationBox.FontFamily = new FontFamily("Microsoft YaHei UI, Segoe UI");
            _translationBox.FontSize = 13.5;
            _translationBox.TextWrapping = TextWrapping.Wrap;
            _translationBox.VerticalScrollBarVisibility = ScrollBarVisibility.Auto;
            _translationBox.Text = "复制缅甸语字幕后，此处自动显示中文译文";

            Grid.SetRow(_translationBox, 1);
            transGrid.Children.Add(_translationBox);

            transBorder.Child = transGrid;
            Grid.SetRow(transBorder, 4);
            root.Children.Add(transBorder);

            // Row 5: 按钮栏 + 翻译/过滤开关 + 音量滑块
            DockPanel controlBar = new DockPanel();
            controlBar.LastChildFill = false;
            controlBar.Margin = new Thickness(0, 0, 0, 6);

            StackPanel leftBtns = new StackPanel();
            leftBtns.Orientation = Orientation.Horizontal;

            _rereadBtn = MakeButton("▶ 朗读/重读", "#D95D39", "#FFFFFF", 84);
            _rereadBtn.ToolTip = "朗读当前框内文本或重读上一句 (Alt+R)";
            _rereadBtn.Click += (s, e) =>
            {
                Dictionary<string, object> payload = new Dictionary<string, object>();
                payload["type"] = "reread";
                payload["text"] = _subtitleBox.Text;
                Emit(payload);
            };
            leftBtns.Children.Add(_rereadBtn);

            _stopBtn = MakeButton("■ 停止", "#2B2E38", "#E6E8EE", 56);
            _stopBtn.ToolTip = "立刻停止朗读 (Alt+S)";
            _stopBtn.Click += (s, e) => EmitSimple("stop");
            leftBtns.Children.Add(_stopBtn);

            _toggleBtn = MakeButton("⏸ 暂停监听", "#2B2E38", "#E6E8EE", 78);
            _toggleBtn.ToolTip = "暂停或恢复 Ctrl+C 自动朗读 (Alt+P)";
            _toggleBtn.Click += (s, e) => EmitSimple("toggle_enabled");
            leftBtns.Children.Add(_toggleBtn);

            DockPanel.SetDock(leftBtns, Dock.Left);
            controlBar.Children.Add(leftBtns);

            StackPanel rightControls = new StackPanel();
            rightControls.Orientation = Orientation.Horizontal;
            rightControls.VerticalAlignment = VerticalAlignment.Center;

            _translateCheck = new CheckBox();
            _translateCheck.Content = "译中";
            _translateCheck.IsChecked = true;
            _translateCheck.Foreground = BrushFromHex("#E6B86A");
            _translateCheck.VerticalAlignment = VerticalAlignment.Center;
            _translateCheck.Margin = new Thickness(0, 0, 7, 0);
            _translateCheck.FontSize = 11.5;
            _translateCheck.ToolTip = "勾选后同步翻译为简体中文（与语音并行，不拖慢朗读）";
            _translateCheck.Checked += (s, e) => OnTranslateChanged(true);
            _translateCheck.Unchecked += (s, e) => OnTranslateChanged(false);
            rightControls.Children.Add(_translateCheck);

            _onlyMyanmarCheck = new CheckBox();
            _onlyMyanmarCheck.Content = "仅缅语";
            _onlyMyanmarCheck.IsChecked = true;
            _onlyMyanmarCheck.Foreground = BrushFromHex("#C7CBD6");
            _onlyMyanmarCheck.VerticalAlignment = VerticalAlignment.Center;
            _onlyMyanmarCheck.Margin = new Thickness(0, 0, 7, 0);
            _onlyMyanmarCheck.FontSize = 11.5;
            _onlyMyanmarCheck.ToolTip = "勾选后只有复制内容包含缅甸语时才朗读，复制中文/英文不打扰";
            _onlyMyanmarCheck.Checked += (s, e) => OnOnlyMyanmarChanged(true);
            _onlyMyanmarCheck.Unchecked += (s, e) => OnOnlyMyanmarChanged(false);
            rightControls.Children.Add(_onlyMyanmarCheck);

            _volumeSlider = new Slider();
            _volumeSlider.Minimum = 0;
            _volumeSlider.Maximum = 100;
            _volumeSlider.Value = 100;
            _volumeSlider.Width = 52;
            _volumeSlider.VerticalAlignment = VerticalAlignment.Center;
            _volumeSlider.ToolTip = "朗读音量";
            _volumeSlider.ValueChanged += (s, e) =>
            {
                int vol = (int)Math.Round(_volumeSlider.Value);
                if (_volumeLabel != null)
                {
                    _volumeLabel.Text = vol.ToString() + "%";
                }
                _player.Volume = Math.Max(0.0, Math.Min(1.0, vol / 100.0));
                if (!_updatingUi)
                {
                    Dictionary<string, object> payload = new Dictionary<string, object>();
                    payload["type"] = "set_volume";
                    payload["volume"] = vol;
                    Emit(payload);
                }
            };
            rightControls.Children.Add(_volumeSlider);

            _volumeLabel = new TextBlock();
            _volumeLabel.Text = "100%";
            _volumeLabel.Width = 32;
            _volumeLabel.FontSize = 11;
            _volumeLabel.Foreground = BrushFromHex("#9CA3AF");
            _volumeLabel.VerticalAlignment = VerticalAlignment.Center;
            _volumeLabel.Margin = new Thickness(3, 0, 0, 0);
            rightControls.Children.Add(_volumeLabel);

            DockPanel.SetDock(rightControls, Dock.Right);
            controlBar.Children.Add(rightControls);

            Grid.SetRow(controlBar, 5);
            root.Children.Add(controlBar);

            // Row 6: 底部提示/引擎状态栏
            _detailLabel = new TextBlock();
            _detailLabel.Text = "Alt+点字幕格自动读 · Ctrl+C朗读翻译 · 拖入.srt整本秒播 · Alt+R重读 · Alt+S停止";
            _detailLabel.FontSize = 11;
            _detailLabel.Foreground = BrushFromHex("#9CA3AF");
            _detailLabel.TextTrimming = TextTrimming.CharacterEllipsis;
            Grid.SetRow(_detailLabel, 6);
            root.Children.Add(_detailLabel);

            Content = root;
        }

        private void OnTopMostChanged(bool val)
        {
            Topmost = val;
            if (_updatingUi) return;
            Dictionary<string, object> payload = new Dictionary<string, object>();
            payload["type"] = "toggle_topmost";
            payload["value"] = val;
            Emit(payload);
        }

        private void OnOnlyMyanmarChanged(bool val)
        {
            _onlyMyanmar = val;
            if (_updatingUi) return;
            Dictionary<string, object> payload = new Dictionary<string, object>();
            payload["type"] = "toggle_only_myanmar";
            payload["value"] = val;
            Emit(payload);
        }

        private void OnAltClickChanged(bool val)
        {
            _altClickEnabled = val;
            if (_updatingUi) return;
            Dictionary<string, object> payload = new Dictionary<string, object>();
            payload["type"] = "toggle_alt_click";
            payload["value"] = val;
            Emit(payload);
        }

        private void BeginCalibration()
        {
            _calibrating = true;
            _calibrateStartTick = Environment.TickCount;
            _calibrateBtn.Content = "请去点字幕框...";
            _calibrateBtn.Background = BrushFromHex("#B45309");
            _calibrateStatusLabel.Text = "请去达芬奇右侧【检查器 → 字幕】输入框点一下左键（右键取消）";
            _calibrateStatusLabel.Foreground = BrushFromHex("#FDE047");
            _detailLabel.Text = "标定模式：点一次检查器里的缅甸语字幕框即可完成定位（右键取消）";
        }

        private void FinishCalibration(int x, int y)
        {
            _calibrating = false;
            _inspectorCalibrated = true;
            _inspectorX = x;
            _inspectorY = y;
            _altClickEnabled = true;
            RefreshCalibrationUi();

            Dictionary<string, object> payload = new Dictionary<string, object>();
            payload["type"] = "set_inspector_point";
            payload["x"] = x;
            payload["y"] = y;
            Emit(payload);
        }

        private void CancelCalibration()
        {
            _calibrating = false;
            RefreshCalibrationUi();
            _detailLabel.Text = "已取消字幕框定位";
        }

        private void RefreshCalibrationUi()
        {
            _calibrateBtn.Content = _inspectorCalibrated ? "🎯 重定字幕框" : "🎯 定位字幕框";
            _calibrateBtn.Background = BrushFromHex(_inspectorCalibrated ? "#2D3B32" : "#3A2D4F");
            if (_inspectorCalibrated)
            {
                _calibrateStatusLabel.Text = string.Format("✅ 已定位 ({0},{1}) · 按住 Alt 单击字幕格自动读", _inspectorX, _inspectorY);
                _calibrateStatusLabel.Foreground = BrushFromHex("#86EFAC");
            }
            else
            {
                _calibrateStatusLabel.Text = "未定位：先点左侧按钮，再去检查器字幕框点一下";
                _calibrateStatusLabel.Foreground = BrushFromHex("#FBBF24");
            }
        }

        private void OnTranslateChanged(bool val)
        {
            if (_updatingUi) return;
            Dictionary<string, object> payload = new Dictionary<string, object>();
            payload["type"] = "toggle_translate";
            payload["value"] = val;
            Emit(payload);
        }

        private void OpenSrtDialog()
        {
            OpenFileDialog dlg = new OpenFileDialog();
            dlg.Title = "选择要预加载的缅甸语字幕文件 (.srt / .txt)";
            dlg.Filter = "字幕文件 (*.srt;*.txt)|*.srt;*.txt|所有文件 (*.*)|*.*";
            if (!string.IsNullOrEmpty(_lastSrtDir) && Directory.Exists(_lastSrtDir))
            {
                dlg.InitialDirectory = _lastSrtDir;
            }
            bool? ok = dlg.ShowDialog(this);
            if (ok.HasValue && ok.Value && !string.IsNullOrEmpty(dlg.FileName))
            {
                Dictionary<string, object> payload = new Dictionary<string, object>();
                payload["type"] = "load_srt";
                payload["filePath"] = dlg.FileName;
                Emit(payload);
            }
        }

        private void OnWindowPreviewDragOver(object sender, DragEventArgs e)
        {
            if (e.Data.GetDataPresent(DataFormats.FileDrop))
            {
                e.Effects = DragDropEffects.Copy;
                e.Handled = true;
            }
        }

        private void OnWindowPreviewDrop(object sender, DragEventArgs e)
        {
            if (!e.Data.GetDataPresent(DataFormats.FileDrop)) return;
            string[] files = e.Data.GetData(DataFormats.FileDrop) as string[];
            if (files == null || files.Length == 0) return;

            string picked = null;
            for (int i = 0; i < files.Length; i++)
            {
                string ext = System.IO.Path.GetExtension(files[i]).ToLowerInvariant();
                if (ext == ".srt" || ext == ".txt")
                {
                    picked = files[i];
                    break;
                }
            }
            e.Handled = true;
            if (picked == null)
            {
                EmitHint("仅支持拖入 .srt 或 .txt 字幕文件");
                return;
            }

            Dictionary<string, object> payload = new Dictionary<string, object>();
            payload["type"] = "load_srt";
            payload["filePath"] = picked;
            Emit(payload);
        }

        private void CopyTranslationSafely()
        {
            if (_translationBox == null) return;
            string text = _translationBox.Text;
            if (string.IsNullOrWhiteSpace(text) || text.StartsWith("复制缅甸语字幕后") || text == "正在翻译中文...")
            {
                return;
            }
            try
            {
                _ignoreClipText = text;
                _ignoreClipUntilTick = unchecked(Environment.TickCount + 800);
                Clipboard.SetText(text);
                _detailLabel.Text = "已复制中文译文到剪贴板";
            }
            catch (Exception)
            {
                _detailLabel.Text = "复制失败，请稍后重试";
            }
        }

        private void SetupMediaPlayer()
        {
            _player.MediaEnded += (s, e) =>
            {
                int finishedId = _currentPlayId;
                _player.Stop();
                _player.Close();
                if (finishedId > 0)
                {
                    _currentPlayId = 0;
                    Dictionary<string, object> payload = new Dictionary<string, object>();
                    payload["type"] = "playback_ended";
                    payload["id"] = finishedId;
                    Emit(payload);
                }
            };

            _player.MediaFailed += (s, e) =>
            {
                int failedId = _currentPlayId;
                _player.Close();
                if (failedId > 0)
                {
                    _currentPlayId = 0;
                    Dictionary<string, object> payload = new Dictionary<string, object>();
                    payload["type"] = "playback_error";
                    payload["id"] = failedId;
                    payload["error"] = (e.ErrorException != null) ? e.ErrorException.Message : "MediaFailed";
                    Emit(payload);
                }
            };
        }

        private void OnSourceInitialized(object sender, EventArgs e)
        {
            _hwnd = new WindowInteropHelper(this).Handle;
            _hwndSource = HwndSource.FromHwnd(_hwnd);
            if (_hwndSource != null)
            {
                _hwndSource.AddHook(WndProc);
            }

            _clipboardListenerAdded = AddClipboardFormatListener(_hwnd);

            // 安装低级鼠标钩子，用于检测达芬奇时间线上的 Alt+左键单击字幕格
            _mouseProc = new LowLevelMouseProc(MouseHookCallback);
            _mouseHook = SetWindowsHookEx(WH_MOUSE_LL, _mouseProc, GetModuleHandle(null), 0);

            List<string> failedHotkeys = new List<string>();
            TryRegisterHotkey(HK_REREAD, VK_R, "Alt+R", failedHotkeys);
            TryRegisterHotkey(HK_STOP, VK_S, "Alt+S", failedHotkeys);
            TryRegisterHotkey(HK_VOICE, VK_V, "Alt+V", failedHotkeys);
            TryRegisterHotkey(HK_TOGGLE, VK_P, "Alt+P", failedHotkeys);
            TryRegisterHotkey(HK_PREV, VK_OEM_4, "Alt+[", failedHotkeys);
            TryRegisterHotkey(HK_NEXT, VK_OEM_6, "Alt+]", failedHotkeys);

            StartStdinLoop();

            Dictionary<string, object> ready = new Dictionary<string, object>();
            ready["type"] = "ready";
            ready["clipboardHooked"] = _clipboardListenerAdded;
            ready["failedHotkeys"] = failedHotkeys.ToArray();
            Emit(ready);
        }

        private void TryRegisterHotkey(int id, uint vk, string label, List<string> failedList)
        {
            if (RegisterHotKey(_hwnd, id, MOD_ALT | MOD_NOREPEAT, vk))
            {
                _registeredHotkeys.Add(id);
            }
            else
            {
                failedList.Add(label);
            }
        }

        private IntPtr WndProc(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled)
        {
            if (msg == WM_CLIPBOARDUPDATE)
            {
                HandleClipboardUpdate();
                handled = true;
            }
            else if (msg == WM_HOTKEY)
            {
                int hkId = wParam.ToInt32();
                if (hkId == HK_REREAD)
                {
                    Dictionary<string, object> payload = new Dictionary<string, object>();
                    payload["type"] = "reread";
                    Emit(payload);
                }
                else if (hkId == HK_STOP)
                {
                    EmitSimple("stop");
                }
                else if (hkId == HK_VOICE)
                {
                    EmitSimple("toggle_voice");
                }
                else if (hkId == HK_TOGGLE)
                {
                    EmitSimple("toggle_enabled");
                }
                else if (hkId == HK_PREV)
                {
                    EmitSimple("srt_prev");
                }
                else if (hkId == HK_NEXT)
                {
                    EmitSimple("srt_next");
                }
                handled = true;
            }
            return IntPtr.Zero;
        }

        private bool IsPrivateClipboardContent()
        {
            if (_fmtClipboardViewerIgnore != 0 && IsClipboardFormatAvailable(_fmtClipboardViewerIgnore))
            {
                return true;
            }
            if (_fmtExcludeMonitor != 0 && IsClipboardFormatAvailable(_fmtExcludeMonitor))
            {
                return true;
            }
            return false;
        }

        private void HandleClipboardUpdate()
        {
            // 识别 KeePassXC / 1Password / Bitwarden 等密码管理器设置的隐私标记，直接在底层跳过不读取
            if (IsPrivateClipboardContent()) return;

            string text = ReadClipboardTextWithRetry();
            if (string.IsNullOrEmpty(text)) return;

            int now = Environment.TickCount;
            // 忽略本程序“复制译文”按钮刚写入剪贴板的内容，防止触发循环
            if (_ignoreClipText != null && text == _ignoreClipText && unchecked(_ignoreClipUntilTick - now) > 0)
            {
                _ignoreClipText = null;
                return;
            }
            uint elapsed = unchecked((uint)(now - _lastClipTick));
            // 仅防抖 250ms 内同一软件重复写入；250ms 后再次按 Ctrl+C 复制同一句也会正常重读！
            if (text == _lastClipText && elapsed < 250)
            {
                return;
            }
            _lastClipText = text;
            _lastClipTick = now;

            Dictionary<string, object> payload = new Dictionary<string, object>();
            payload["type"] = "clipboard";
            payload["text"] = text;
            Emit(payload);
        }

        private bool IsAltKeyDown()
        {
            return (GetAsyncKeyState(VK_MENU) & 0x8000) != 0;
        }

        private bool IsPointInsideSelf(int x, int y)
        {
            if (_hwnd == IntPtr.Zero) return false;
            RECT r;
            if (!GetWindowRect(_hwnd, out r)) return false;
            return x >= r.Left && x <= r.Right && y >= r.Top && y <= r.Bottom;
        }

        private IntPtr MouseHookCallback(int nCode, IntPtr wParam, IntPtr lParam)
        {
            if (nCode >= 0)
            {
                MSLLHOOKSTRUCT info = (MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(MSLLHOOKSTRUCT));
                // 忽略本程序或系统注入的模拟鼠标事件，避免重入
                if ((info.flags & LLMHF_INJECTED) == 0)
                {
                    int msg = wParam.ToInt32();
                    if (_calibrating)
                    {
                        uint sinceStart = unchecked((uint)(Environment.TickCount - _calibrateStartTick));
                        if (msg == WM_RBUTTONDOWN)
                        {
                            _calibrating = false;
                            Dispatcher.BeginInvoke(new Action(delegate { CancelCalibration(); }));
                        }
                        else if (msg == WM_LBUTTONDOWN && sinceStart > 160 && !IsPointInsideSelf(info.pt.X, info.pt.Y))
                        {
                            _calibrating = false;
                            int cx = info.pt.X;
                            int cy = info.pt.Y;
                            Dispatcher.BeginInvoke(new Action(delegate { FinishCalibration(cx, cy); }));
                        }
                    }
                    else if (_altClickEnabled && !_capturingFromResolve)
                    {
                        if (msg == WM_LBUTTONDOWN)
                        {
                            if (IsAltKeyDown() && !IsPointInsideSelf(info.pt.X, info.pt.Y))
                            {
                                _altDownPending = true;
                                _altDownX = info.pt.X;
                                _altDownY = info.pt.Y;
                                _altDownTick = Environment.TickCount;
                            }
                            else
                            {
                                _altDownPending = false;
                            }
                        }
                        else if (msg == WM_LBUTTONUP && _altDownPending)
                        {
                            _altDownPending = false;
                            int dx = Math.Abs(info.pt.X - _altDownX);
                            int dy = Math.Abs(info.pt.Y - _altDownY);
                            uint holdMs = unchecked((uint)(Environment.TickCount - _altDownTick));
                            // 仅在原地单击（位移<=6px、按下<800ms）触发，完全不影响 Alt+拖动复制片段！
                            if (dx <= 6 && dy <= 6 && holdMs < 800)
                            {
                                int clickX = info.pt.X;
                                int clickY = info.pt.Y;
                                Dispatcher.BeginInvoke(new Action(delegate { TriggerAltClickCapture(clickX, clickY); }));
                            }
                        }
                    }
                }
            }
            return CallNextHookEx(_mouseHook, nCode, wParam, lParam);
        }

        private bool IsPointOnResolveWindow(int x, int y)
        {
            try
            {
                POINT pt;
                pt.X = x;
                pt.Y = y;
                IntPtr h = WindowFromPoint(pt);
                if (h == IntPtr.Zero) return false;
                IntPtr root = GetAncestor(h, GA_ROOT);
                if (root != IntPtr.Zero) h = root;
                uint pid;
                GetWindowThreadProcessId(h, out pid);
                if (pid == 0) return false;
                using (Process p = Process.GetProcessById((int)pid))
                {
                    string name = (p.ProcessName != null) ? p.ProcessName : "";
                    return string.Equals(name, "Resolve", StringComparison.OrdinalIgnoreCase);
                }
            }
            catch (Exception)
            {
                return false;
            }
        }

        private void TriggerAltClickCapture(int clickX, int clickY)
        {
            if (_capturingFromResolve || !_altClickEnabled) return;
            if (!IsPointOnResolveWindow(clickX, clickY)) return;

            if (!_inspectorCalibrated)
            {
                EmitHint("检测到在达芬奇 Alt+点击，请先点一次上方“🎯 定位字幕框”标定右侧字幕框位置");
                return;
            }

            _capturingFromResolve = true;
            int targetX = _inspectorX;
            int targetY = _inspectorY;
            bool onlyMy = _onlyMyanmar;

            Thread worker = new Thread(new ThreadStart(delegate
            {
                try
                {
                    // 等待达芬奇选中字幕格并刷新右侧检查器文本
                    Thread.Sleep(130);

                    // 第 1 级：尝试 Windows UI Automation 无感直读（不动鼠标、零闪烁）
                    string uiaText = TryReadTextByUia(targetX, targetY);
                    if (!string.IsNullOrWhiteSpace(uiaText) && (!onlyMy || _myanmarRegex.IsMatch(uiaText)))
                    {
                        Dictionary<string, object> payload = new Dictionary<string, object>();
                        payload["type"] = "clipboard";
                        payload["text"] = uiaText;
                        Emit(payload);
                        return;
                    }

                    // 二次安全确认：目标字幕框坐标此刻也必须属于达芬奇窗口（未被其他软件弹窗遮挡），严防误点其他应用
                    if (!IsPointOnResolveWindow(targetX, targetY))
                    {
                        EmitHint("检查器字幕框当前被其他窗口遮挡，已安全中止自动点击");
                        return;
                    }

                    // 第 2 级：通用安全瞬时取词（先逻辑松开 Alt，点击检查器字幕框 Ctrl+A Ctrl+C，再毫秒还原鼠标）
                    POINT origPt;
                    bool hasOrig = GetCursorPos(out origPt);
                    uint seqBefore = GetClipboardSequenceNumber();

                    // 清空防抖时间戳，允许连点同一字幕格重复朗读
                    _lastClipTick = 0;

                    // 临时释放逻辑 Alt，防止用户手指按住 Alt 时 Ctrl+A 变成 Ctrl+Alt+A
                    SendKey(VK_LMENU, true);
                    SendKey(VK_RMENU, true);
                    Thread.Sleep(15);

                    SetCursorPos(targetX, targetY);
                    Thread.Sleep(15);
                    SendLeftClick();
                    Thread.Sleep(55);

                    SendCtrlCombo(VK_A);
                    Thread.Sleep(35);
                    SendCtrlCombo(VK_C);
                    Thread.Sleep(55);

                    if (hasOrig)
                    {
                        SetCursorPos(origPt.X, origPt.Y);
                    }

                    // 检查剪贴板是否有新内容写入
                    uint seqAfter = GetClipboardSequenceNumber();
                    if (seqAfter == seqBefore)
                    {
                        Thread.Sleep(90);
                        seqAfter = GetClipboardSequenceNumber();
                    }
                    if (seqAfter == seqBefore)
                    {
                        EmitHint("未从字幕框取到文字：请确认达芬奇右侧已打开【检查器 → 字幕】面板，或重点“🎯 重定字幕框”");
                    }
                }
                catch (Exception)
                {
                    // ignore transient capture error
                }
                finally
                {
                    _capturingFromResolve = false;
                }
            }));
            worker.IsBackground = true;
            worker.Start();
        }

        private string TryReadTextByUia(int x, int y)
        {
            try
            {
                AutomationElement el = AutomationElement.FromPoint(new System.Windows.Point(x, y));
                if (el == null) return null;

                object patternObj;
                if (el.TryGetCurrentPattern(ValuePattern.Pattern, out patternObj))
                {
                    ValuePattern vp = patternObj as ValuePattern;
                    if (vp != null && !string.IsNullOrWhiteSpace(vp.Current.Value))
                    {
                        return vp.Current.Value;
                    }
                }
                if (el.TryGetCurrentPattern(TextPattern.Pattern, out patternObj))
                {
                    TextPattern tp = patternObj as TextPattern;
                    if (tp != null && tp.DocumentRange != null)
                    {
                        string t = tp.DocumentRange.GetText(-1);
                        if (!string.IsNullOrWhiteSpace(t)) return t;
                    }
                }
            }
            catch (Exception)
            {
                // Qt 控件未开启可访问性时静默回退到第 2 级
            }
            return null;
        }

        private void SendLeftClick()
        {
            INPUT[] inputs = new INPUT[2];
            inputs[0].type = INPUT_MOUSE;
            inputs[0].u.mi.dwFlags = MOUSEEVENTF_LEFTDOWN;
            inputs[1].type = INPUT_MOUSE;
            inputs[1].u.mi.dwFlags = MOUSEEVENTF_LEFTUP;
            SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
        }

        private void SendKey(ushort vk, bool keyUp)
        {
            INPUT[] inputs = new INPUT[1];
            inputs[0].type = INPUT_KEYBOARD;
            inputs[0].u.ki.wVk = vk;
            inputs[0].u.ki.dwFlags = keyUp ? KEYEVENTF_KEYUP : 0;
            SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT)));
        }

        private void SendCtrlCombo(ushort vk)
        {
            INPUT[] inputs = new INPUT[4];
            inputs[0].type = INPUT_KEYBOARD;
            inputs[0].u.ki.wVk = VK_CONTROL;
            inputs[1].type = INPUT_KEYBOARD;
            inputs[1].u.ki.wVk = vk;
            inputs[2].type = INPUT_KEYBOARD;
            inputs[2].u.ki.wVk = vk;
            inputs[2].u.ki.dwFlags = KEYEVENTF_KEYUP;
            inputs[3].type = INPUT_KEYBOARD;
            inputs[3].u.ki.wVk = VK_CONTROL;
            inputs[3].u.ki.dwFlags = KEYEVENTF_KEYUP;
            SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
        }

        private void EmitHint(string message)
        {
            Dictionary<string, object> payload = new Dictionary<string, object>();
            payload["type"] = "alt_click_hint";
            payload["message"] = message;
            Emit(payload);
        }

        private string ReadClipboardTextWithRetry()
        {
            for (int i = 0; i < 6; i++)
            {
                try
                {
                    if (Clipboard.ContainsText(TextDataFormat.UnicodeText))
                    {
                        return Clipboard.GetText(TextDataFormat.UnicodeText);
                    }
                    if (Clipboard.ContainsText())
                    {
                        return Clipboard.GetText();
                    }
                    return null;
                }
                catch (COMException)
                {
                    Thread.Sleep(25);
                }
                catch (Exception)
                {
                    return null;
                }
            }
            return null;
        }

        private void StartStdinLoop()
        {
            Thread readerThread = new Thread(new ThreadStart(StdinLoop));
            readerThread.IsBackground = true;
            readerThread.Start();
        }

        private void StdinLoop()
        {
            try
            {
                while (true)
                {
                    string line = Console.In.ReadLine();
                    if (line == null)
                    {
                        Dispatcher.BeginInvoke(new Action(delegate { Close(); }));
                        break;
                    }
                    if (string.IsNullOrWhiteSpace(line)) continue;

                    string captured = line;
                    Dispatcher.BeginInvoke(new Action(delegate { ProcessCommand(captured); }));
                }
            }
            catch (Exception)
            {
                Dispatcher.BeginInvoke(new Action(delegate { Close(); }));
            }
        }

        private void ProcessCommand(string jsonLine)
        {
            Dictionary<string, object> msg;
            try
            {
                msg = _json.Deserialize<Dictionary<string, object>>(jsonLine);
            }
            catch (Exception)
            {
                return;
            }
            if (msg == null || !msg.ContainsKey("cmd")) return;

            string cmd = Convert.ToString(msg["cmd"]);

            if (cmd == "play")
            {
                int id = msg.ContainsKey("id") ? Convert.ToInt32(msg["id"]) : 0;
                string filePath = msg.ContainsKey("filePath") ? Convert.ToString(msg["filePath"]) : "";
                int volume = msg.ContainsKey("volume") ? Convert.ToInt32(msg["volume"]) : 100;

                if (!string.IsNullOrEmpty(filePath))
                {
                    try
                    {
                        Uri playUri;
                        if (!Uri.TryCreate(filePath, UriKind.Absolute, out playUri) ||
                            !playUri.IsFile ||
                            playUri.IsUnc ||
                            !string.Equals(System.IO.Path.GetExtension(playUri.LocalPath), ".mp3", StringComparison.OrdinalIgnoreCase))
                        {
                            throw new InvalidOperationException("仅允许播放本地缓存 .mp3 文件");
                        }
                        _currentPlayId = id;
                        _player.Stop();
                        _player.Close();
                        _player.Volume = Math.Max(0.0, Math.Min(1.0, volume / 100.0));
                        _player.Open(playUri);
                        _player.Play();
                    }
                    catch (Exception ex)
                    {
                        _currentPlayId = 0;
                        Dictionary<string, object> err = new Dictionary<string, object>();
                        err["type"] = "playback_error";
                        err["id"] = id;
                        err["error"] = ex.Message;
                        Emit(err);
                    }
                }
            }
            else if (cmd == "stop")
            {
                _currentPlayId = 0;
                _player.Stop();
                _player.Close();
            }
            else if (cmd == "volume")
            {
                int volume = msg.ContainsKey("volume") ? Convert.ToInt32(msg["volume"]) : 100;
                _player.Volume = Math.Max(0.0, Math.Min(1.0, volume / 100.0));
            }
            else if (cmd == "state")
            {
                ApplyUiState(msg);
            }
            else if (cmd == "translation")
            {
                string text = msg.ContainsKey("text") && msg["text"] != null ? Convert.ToString(msg["text"]) : "";
                string meta = msg.ContainsKey("meta") && msg["meta"] != null ? Convert.ToString(msg["meta"]) : "";
                if (_translationBox != null)
                {
                    _translationBox.Text = string.IsNullOrEmpty(text) ? "（中文翻译已关闭）" : text;
                }
                if (_translationMetaLabel != null && !string.IsNullOrEmpty(meta))
                {
                    _translationMetaLabel.Text = meta;
                }
            }
            else if (cmd == "srt_status")
            {
                ApplySrtStatus(msg);
            }
            else if (cmd == "quit")
            {
                Close();
            }
        }

        private void ApplyUiState(Dictionary<string, object> msg)
        {
            _updatingUi = true;
            try
            {
                if (msg.ContainsKey("config") && msg["config"] is Dictionary<string, object>)
                {
                    Dictionary<string, object> cfg = (Dictionary<string, object>)msg["config"];

                    if (cfg.ContainsKey("voice"))
                    {
                        string voice = Convert.ToString(cfg["voice"]);
                        _voiceBtn.Content = (voice == "my-MM-ThihaNeural") ? "男声 (Thiha)" : "女声 (Nilar)";
                    }
                    if (cfg.ContainsKey("rate"))
                    {
                        string rate = Convert.ToString(cfg["rate"]);
                        int idx = Array.IndexOf(_rateValues, rate);
                        if (idx >= 0) _rateCombo.SelectedIndex = idx;
                    }
                    if (cfg.ContainsKey("volume"))
                    {
                        int vol = Convert.ToInt32(cfg["volume"]);
                        _volumeSlider.Value = vol;
                        _volumeLabel.Text = vol.ToString() + "%";
                        _player.Volume = Math.Max(0.0, Math.Min(1.0, vol / 100.0));
                    }
                    if (cfg.ContainsKey("enabled"))
                    {
                        bool enabled = Convert.ToBoolean(cfg["enabled"]);
                        _toggleBtn.Content = enabled ? "⏸ 暂停监听" : "▶ 恢复监听";
                        _toggleBtn.Background = BrushFromHex(enabled ? "#2B2E38" : "#4B3A1E");
                    }
                    if (cfg.ContainsKey("onlyMyanmar"))
                    {
                        bool om = Convert.ToBoolean(cfg["onlyMyanmar"]);
                        _onlyMyanmar = om;
                        _onlyMyanmarCheck.IsChecked = om;
                    }
                    if (cfg.ContainsKey("translateToZh"))
                    {
                        _translateCheck.IsChecked = Convert.ToBoolean(cfg["translateToZh"]);
                    }
                    if (cfg.ContainsKey("altClickRead"))
                    {
                        bool ac = Convert.ToBoolean(cfg["altClickRead"]);
                        _altClickEnabled = ac;
                        _altClickCheck.IsChecked = ac;
                    }
                    if (cfg.ContainsKey("inspectorX") && cfg.ContainsKey("inspectorY") && cfg["inspectorX"] != null && cfg["inspectorY"] != null)
                    {
                        _inspectorX = Convert.ToInt32(cfg["inspectorX"]);
                        _inspectorY = Convert.ToInt32(cfg["inspectorY"]);
                        _inspectorCalibrated = true;
                        RefreshCalibrationUi();
                    }
                    if (cfg.ContainsKey("topMost"))
                    {
                        bool tm = Convert.ToBoolean(cfg["topMost"]);
                        _topMostCheck.IsChecked = tm;
                        Topmost = tm;
                    }
                    if (cfg.ContainsKey("lastSrtDir") && cfg["lastSrtDir"] != null)
                    {
                        _lastSrtDir = Convert.ToString(cfg["lastSrtDir"]);
                    }
                }

                if (msg.ContainsKey("lastText") && msg["lastText"] != null)
                {
                    string lastText = Convert.ToString(msg["lastText"]);
                    if (!string.IsNullOrEmpty(lastText) && _subtitleBox.Text != lastText)
                    {
                        _subtitleBox.Text = lastText;
                    }
                }

                if (msg.ContainsKey("statusText") && msg["statusText"] != null)
                {
                    string st = Convert.ToString(msg["statusText"]);
                    if (!string.IsNullOrEmpty(st)) _statusLabel.Text = st;
                }

                if (msg.ContainsKey("statusKind") && msg["statusKind"] != null)
                {
                    string kind = Convert.ToString(msg["statusKind"]);
                    if (kind == "playing") _statusDot.Fill = BrushFromHex("#3B82F6");
                    else if (kind == "loading") _statusDot.Fill = BrushFromHex("#F59E0B");
                    else if (kind == "paused") _statusDot.Fill = BrushFromHex("#6B7280");
                    else if (kind == "error") _statusDot.Fill = BrushFromHex("#EF4444");
                    else _statusDot.Fill = BrushFromHex("#22C55E");
                }

                if (msg.ContainsKey("detailText") && msg["detailText"] != null)
                {
                    string dt = Convert.ToString(msg["detailText"]);
                    if (!string.IsNullOrEmpty(dt)) _detailLabel.Text = dt;
                }
            }
            finally
            {
                _updatingUi = false;
            }
        }

        private void ApplySrtStatus(Dictionary<string, object> msg)
        {
            if (!msg.ContainsKey("status") || !(msg["status"] is Dictionary<string, object>)) return;
            Dictionary<string, object> st = (Dictionary<string, object>)msg["status"];

            bool loaded = st.ContainsKey("loaded") && Convert.ToBoolean(st["loaded"]);
            if (!loaded)
            {
                _srtStatusLabel.Text = "拖入或导入 .srt 整本预加载 → 0ms 秒播";
                _srtStatusLabel.Foreground = BrushFromHex("#A5B4CC");
                _srtProgressBar.Visibility = Visibility.Collapsed;
                _srtProgressBar.Value = 0;
                _clearSrtBtn.Visibility = Visibility.Collapsed;
                _prevCueBtn.IsEnabled = false;
                _prevCueBtn.Opacity = 0.45;
                _nextCueBtn.IsEnabled = false;
                _nextCueBtn.Opacity = 0.45;
                return;
            }

            string fileName = st.ContainsKey("fileName") ? Convert.ToString(st["fileName"]) : "SRT";
            int totalCues = st.ContainsKey("totalCues") ? Convert.ToInt32(st["totalCues"]) : 0;
            int currentIndex = st.ContainsKey("currentIndex") ? Convert.ToInt32(st["currentIndex"]) : -1;
            int done = st.ContainsKey("done") ? Convert.ToInt32(st["done"]) : 0;
            int failed = st.ContainsKey("failed") ? Convert.ToInt32(st["failed"]) : 0;
            int total = st.ContainsKey("total") ? Convert.ToInt32(st["total"]) : 0;
            bool running = st.ContainsKey("running") && Convert.ToBoolean(st["running"]);

            double pct = (total > 0) ? Math.Min(100.0, (done + failed) * 100.0 / total) : 100.0;
            string posText = (currentIndex >= 0 && totalCues > 0)
                ? string.Format(" · 第 {0}/{1} 句", currentIndex + 1, totalCues)
                : "";

            _prevCueBtn.IsEnabled = true;
            _prevCueBtn.Opacity = 1.0;
            _nextCueBtn.IsEnabled = true;
            _nextCueBtn.Opacity = 1.0;
            _clearSrtBtn.Visibility = Visibility.Visible;
            _srtProgressBar.Visibility = Visibility.Visible;
            _srtProgressBar.Value = pct;

            if (running)
            {
                _srtStatusLabel.Text = string.Format("预加载 {0}: {1}/{2} ({3}%){4}", fileName, done, total, (int)Math.Round(pct), posText);
                _srtStatusLabel.Foreground = BrushFromHex("#FBBF24");
                _srtProgressBar.Foreground = BrushFromHex("#F59E0B");
            }
            else if (failed > 0)
            {
                _srtStatusLabel.Text = string.Format("⚡ {0} 就绪 {1}/{2} (失败{3}){4}", fileName, done, total, failed, posText);
                _srtStatusLabel.Foreground = BrushFromHex("#86EFAC");
                _srtProgressBar.Foreground = BrushFromHex("#22C55E");
            }
            else
            {
                _srtStatusLabel.Text = string.Format("⚡ {0} 已全部就绪 ({1}/{2} 秒播){3}", fileName, done, total, posText);
                _srtStatusLabel.Foreground = BrushFromHex("#86EFAC");
                _srtProgressBar.Foreground = BrushFromHex("#22C55E");
            }
        }

        private void OnWindowClosed(object sender, EventArgs e)
        {
            _currentPlayId = 0;
            _calibrating = false;
            try { _player.Stop(); _player.Close(); } catch (Exception) { }

            if (_mouseHook != IntPtr.Zero)
            {
                try { UnhookWindowsHookEx(_mouseHook); } catch (Exception) { }
                _mouseHook = IntPtr.Zero;
            }

            if (_hwnd != IntPtr.Zero)
            {
                if (_clipboardListenerAdded)
                {
                    try { RemoveClipboardFormatListener(_hwnd); } catch (Exception) { }
                    _clipboardListenerAdded = false;
                }
                foreach (int hkId in _registeredHotkeys)
                {
                    try { UnregisterHotKey(_hwnd, hkId); } catch (Exception) { }
                }
                _registeredHotkeys.Clear();
            }

            if (_hwndSource != null)
            {
                try { _hwndSource.RemoveHook(WndProc); } catch (Exception) { }
            }

            EmitSimple("window_closed");
        }

        private void EmitSimple(string type)
        {
            Dictionary<string, object> payload = new Dictionary<string, object>();
            payload["type"] = type;
            Emit(payload);
        }

        private void Emit(Dictionary<string, object> payload)
        {
            try
            {
                string json = _json.Serialize(payload);
                lock (_outLock)
                {
                    Console.Out.WriteLine(json);
                    Console.Out.Flush();
                }
            }
            catch (Exception)
            {
                // ignore broken pipe
            }
        }

        public static int GetInputStructSize()
        {
            return Marshal.SizeOf(typeof(INPUT));
        }

        public static void RunBridge()
        {
            Console.InputEncoding = new UTF8Encoding(false);
            Console.OutputEncoding = new UTF8Encoding(false);
            Application app = new Application();
            app.ShutdownMode = ShutdownMode.OnMainWindowClose;
            BridgeWindow win = new BridgeWindow();
            app.Run(win);
        }
    }
}
'@

Add-Type -TypeDefinition $sourceCode -ReferencedAssemblies @(
    "PresentationFramework",
    "PresentationCore",
    "WindowsBase",
    "System.Xaml",
    "System.Web.Extensions",
    "UIAutomationClient",
    "UIAutomationTypes"
)

if ($CheckOnly) {
    $testWin = New-Object DaVinciMyanmarTts.BridgeWindow
    $inputSize = [DaVinciMyanmarTts.BridgeWindow]::GetInputStructSize()
    [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
    Write-Output ("BRIDGE_OK|" + $testWin.Title + "|INPUT_SIZE=" + $inputSize + "|IS64=" + [Environment]::Is64BitProcess)
    exit 0
}

[DaVinciMyanmarTts.BridgeWindow]::RunBridge()
