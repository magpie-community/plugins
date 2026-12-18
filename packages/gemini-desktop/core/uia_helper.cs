// Antigravity Turbo — Windows Native UI Automation Helper for Google Gemini Desktop App
// Clean-room MIT implementation using built-in Windows UIAutomationClient (.NET Framework 4.x, zero NuGet deps).
// Compiles out-of-the-box with:
//   C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe /nologo /optimize+ /platform:anycpu /target:exe
//     /r:UIAutomationClient.dll /r:UIAutomationTypes.dll /r:WindowsBase.dll
//     /r:System.Windows.Forms.dll /r:System.Web.Extensions.dll /out:gemini-uia-helper.exe uia_helper.cs
//
// Exit code contract (aligned with macOS ax_helper.swift):
//   0  - success
//   2  - invalid arguments
//   10 - UIA / accessibility access error
//   11 - Gemini Desktop App not installed or window not found
//   12 - failed to switch to Task mode / start new conversation
//   13 - folder not mounted / slot creation or selection failed
//   14 - input / send / stop / rename failed

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Forms;

namespace AntigravityTurbo
{
    internal static class Native
    {
        public const uint WM_GETOBJECT = 0x003D;
        public const uint SMTO_ABORTIFHUNG = 0x0002;
        public const int SW_RESTORE = 9;
        public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
        public const uint MOUSEEVENTF_LEFTUP = 0x0004;
        public const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
        public const uint MOUSEEVENTF_RIGHTUP = 0x0010;
        public const uint DESKTOP_READOBJECTS = 0x0001;

        [StructLayout(LayoutKind.Sequential)]
        public struct LASTINPUTINFO
        {
            public uint cbSize;
            public uint dwTime;
        }

        [DllImport("user32.dll")]
        public static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern IntPtr OpenInputDesktop(uint dwFlags, bool fInherit, uint dwDesiredAccess);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool CloseDesktop(IntPtr hDesktop);

        [StructLayout(LayoutKind.Sequential)]
        public struct RECT
        {
            public int Left, Top, Right, Bottom;
        }

        [DllImport("user32.dll")]
        public static extern IntPtr GetForegroundWindow();

        [DllImport("user32.dll")]
        public static extern bool SetForegroundWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

        [DllImport("user32.dll")]
        public static extern bool IsIconic(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

        [DllImport("user32.dll")]
        public static extern bool SetProcessDPIAware();

        [DllImport("user32.dll")]
        public static extern bool SetCursorPos(int X, int Y);

        [DllImport("user32.dll")]
        public static extern bool GetCursorPos(out POINT lpPoint);

        [DllImport("user32.dll")]
        public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);

        public const uint KEYEVENTF_KEYUP = 0x0002;
        public const byte VK_CONTROL = 0x11;
        public const byte VK_RETURN = 0x0D;
        public const byte VK_A = 0x41;
        public const byte VK_V = 0x56;

        [DllImport("user32.dll")]
        public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

        [DllImport("user32.dll", CharSet = CharSet.Auto)]
        public static extern IntPtr SendMessageTimeout(
            IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam,
            uint fuFlags, uint uTimeout, out IntPtr lpdwResult);

        [StructLayout(LayoutKind.Sequential)]
        public struct POINT
        {
            public int X, Y;
        }
    }

    internal class Program
    {
        private static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 64 * 1024 * 1024 };

        private static readonly Regex ConvUrlRegex = new Regex(@"https?://gemini\.google\.com/(?:u/\d+/)?app/([a-zA-Z0-9_-]{8,})", RegexOptions.Compiled | RegexOptions.IgnoreCase);
        private static readonly string[] PromptInputNames = { "为 Gemini 输入提示", "Enter a prompt", "Ask Gemini", "Prompt", "输入提示", "描述任务" };
        private static readonly string[] SendButtonNames = { "发送消息", "发送", "提交", "Send message", "Send", "Submit" };
        private static readonly string[] StopButtonNames = { "停止回答", "停止生成", "停止", "Stop response", "Stop generating", "Stop" };
        private static readonly string[] NewChatNames = { "发起新对话", "新对话", "New chat", "Start new chat" };
        private static readonly string[] TaskModeNames = { "任务", "Tasks", "Task" };
        private static readonly string[] OpenSidebarNames = { "打开边栏", "展开菜单", "Open sidebar", "Main menu", "Expand menu" };
        private static readonly string[] CopyButtonNames = { "复制", "复制回答", "Copy", "Copy response" };
        private static readonly string[] AllowButtonNames = { "允许", "Allow", "继续", "Continue", "确认", "Confirm" };
        private static readonly string[] MoreOptionsNames = { "更多选项", "更多操作", "更多", "对话选项", "More options", "More actions", "More", "Options", "Conversation actions" };
        private static readonly string[] DeleteMenuNames = { "删除", "删除对话", "Delete", "Delete chat", "Remove" };
        private static readonly string[] DeleteConfirmNames = { "删除", "确认删除", "Delete", "Confirm delete", "确认", "Confirm" };
        private static readonly string[] CancelButtonNames = { "取消", "Cancel", "关闭", "Close" };
        private static readonly object UiWriteLock = new object();
        private static volatile bool DaemonStopping = false;

        [STAThread]
        public static int Main(string[] args)
        {
            try { Console.OutputEncoding = new UTF8Encoding(false); } catch { }
            try { Console.InputEncoding = new UTF8Encoding(false); } catch { }
            try { Native.SetProcessDPIAware(); } catch { }

            if (args.Length == 0)
            {
                return Emit(2, false, "Missing subcommand", null);
            }

            string cmd = args[0].Trim().ToLowerInvariant();
            try
            {
                switch (cmd)
                {
                    case "check":
                        return CmdCheck();
                    case "resolve-mount":
                        return CmdResolveMount(args);
                    case "dump":
                        return CmdDump();
                    case "composer-ready":
                        return CmdComposerReady();
                    case "read-model":
                        return CmdReadModel();
                    case "connect-folder":
                        return CmdConnectFolder(args);
                    case "prepare-pool-slot":
                        return CmdPreparePoolSlot(args);
                    case "dispatch":
                        return CmdDispatch(args);
                    case "conv-status":
                        return CmdConvStatus(args);
                    case "read-response":
                        return CmdReadResponse(args);
                    case "continue-conv":
                        return CmdContinueConv(args);
                    case "stop-conv":
                    case "click-stop":
                        return CmdStopConv(args);
                    case "dismiss-backup-prompt":
                        return CmdDismissBackupPrompt();
                    case "rename-conv":
                        return CmdRenameConv(args);
                    case "self-test-paths":
                        return CmdSelfTestPaths(args);
                    case "list-sidebar":
                        return CmdListSidebar();
                    case "user-idle-sec":
                        return CmdUserIdleSec();
                    case "delete-conv":
                        return CmdDeleteConv(args);
                    case "daemon":
                        return CmdDaemon(args);
                    default:
                        return Emit(2, false, "Unknown subcommand: " + cmd, null);
                }
            }
            catch (Exception ex)
            {
                return Emit(14, false, null, new Dictionary<string, object> { { "error", ex.Message } });
            }
        }

        private static int Emit(int code, bool ok, string message, Dictionary<string, object> extra)
        {
            var payload = new Dictionary<string, object>();
            payload["ok"] = ok;
            payload["code"] = code;
            if (!string.IsNullOrEmpty(message)) payload["message"] = message;
            if (extra != null)
            {
                foreach (var kv in extra)
                {
                    payload[kv.Key] = kv.Value;
                }
            }
            if (!ok && !payload.ContainsKey("error") && !string.IsNullOrEmpty(message))
            {
                payload["error"] = message;
            }
            Console.WriteLine(Json.Serialize(payload));
            return code;
        }

        private static string GetArg(string[] args, string flag, string defaultVal = "")
        {
            for (int i = 1; i < args.Length - 1; i++)
            {
                if (args[i] == flag) return args[i + 1];
            }
            return defaultVal;
        }

        private static List<string> GetMultiArg(string[] args, string flag)
        {
            var list = new List<string>();
            for (int i = 1; i < args.Length - 1; i++)
            {
                if (args[i] == flag && !string.IsNullOrWhiteSpace(args[i + 1]))
                {
                    list.Add(args[i + 1].Trim());
                }
            }
            return list;
        }

        private static bool HasFlag(string[] args, string flag)
        {
            for (int i = 1; i < args.Length; i++)
            {
                if (args[i] == flag) return true;
            }
            return false;
        }

        private static string ReadPromptArg(string[] args)
        {
            string promptFile = GetArg(args, "--prompt-file", "");
            if (!string.IsNullOrEmpty(promptFile) && File.Exists(promptFile))
            {
                return File.ReadAllText(promptFile, Encoding.UTF8);
            }
            return GetArg(args, "--prompt", "");
        }

        private static string StateDir()
        {
            string env = Environment.GetEnvironmentVariable("GEMINI_APP_RUN_STATE_DIR");
            if (!string.IsNullOrWhiteSpace(env)) return env.Trim();
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            if (string.IsNullOrWhiteSpace(local)) local = Path.GetTempPath();
            return Path.Combine(local, "antigravity-turbo", "state");
        }

        private static string BridgeRootsFile()
        {
            return Path.Combine(StateDir(), "bridge_roots.json");
        }

        private static string FindGeminiExe()
        {
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            var candidates = new List<string>
            {
                Path.Combine(local, "Google", "Gemini", "Gemini.exe"),
                Path.Combine(local, "Programs", "Gemini", "Gemini.exe"),
            };
            foreach (var c in candidates)
            {
                if (File.Exists(c)) return c;
            }
            string baseDir = Path.Combine(local, "Google", "Gemini");
            if (Directory.Exists(baseDir))
            {
                var dirs = Directory.GetDirectories(baseDir, "app-*")
                    .OrderByDescending(d => ParseAppVersion(Path.GetFileName(d)));
                foreach (var d in dirs)
                {
                    string exe = Path.Combine(d, "Gemini.exe");
                    if (File.Exists(exe)) return exe;
                }
            }
            return "";
        }

        private static Version ParseAppVersion(string dirName)
        {
            try
            {
                string raw = dirName.StartsWith("app-", StringComparison.OrdinalIgnoreCase) ? dirName.Substring(4) : dirName;
                Version v;
                if (Version.TryParse(raw, out v)) return v;
            }
            catch { }
            return new Version(0, 0, 0, 0);
        }

        private static Process FindGeminiWindowProcess()
        {
            try
            {
                var procs = Process.GetProcessesByName("Gemini");
                foreach (var p in procs)
                {
                    try
                    {
                        if (p.MainWindowHandle != IntPtr.Zero) return p;
                    }
                    catch { }
                }
            }
            catch { }
            return null;
        }

        private static bool IsGeminiRunning()
        {
            try
            {
                return Process.GetProcessesByName("Gemini").Length > 0;
            }
            catch
            {
                return false;
            }
        }

        private static double GetUserIdleSec()
        {
            try
            {
                var lii = new Native.LASTINPUTINFO();
                lii.cbSize = (uint)Marshal.SizeOf(typeof(Native.LASTINPUTINFO));
                if (Native.GetLastInputInfo(ref lii))
                {
                    uint nowTick = unchecked((uint)Environment.TickCount);
                    uint elapsedMs = unchecked(nowTick - lii.dwTime);
                    return Math.Round(elapsedMs / 1000.0, 2);
                }
            }
            catch { }
            return 0.0;
        }

        private static bool IsScreenLocked()
        {
            try
            {
                IntPtr hDesk = Native.OpenInputDesktop(0, false, Native.DESKTOP_READOBJECTS);
                if (hDesk != IntPtr.Zero)
                {
                    Native.CloseDesktop(hDesk);
                    return false;
                }
                int err = Marshal.GetLastWin32Error();
                // ERROR_ACCESS_DENIED (5) indicates secure desktop / lock screen / UAC
                if (err == 5) return true;
            }
            catch { }
            return false;
        }

        private static AutomationElement GetGeminiRootElement(out IntPtr hwnd, bool wakeUia = true)
        {
            hwnd = IntPtr.Zero;
            var proc = FindGeminiWindowProcess();
            if (proc == null) return null;
            hwnd = proc.MainWindowHandle;
            if (hwnd == IntPtr.Zero) return null;

            var root = AutomationElement.FromHandle(hwnd);
            if (root != null && wakeUia)
            {
                if (Native.IsIconic(hwnd))
                {
                    // Minimized Electron/Chromium windows hide the main webview; restore before UIA lookup
                    Native.ShowWindow(hwnd, Native.SW_RESTORE);
                    Thread.Sleep(500);
                    root = AutomationElement.FromHandle(hwnd);
                }
                // Fast check via FindFirst (stops at first Document instead of scanning entire tree)
                var doc = root.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document));
                if (doc == null)
                {
                    IntPtr res;
                    Native.SendMessageTimeout(hwnd, Native.WM_GETOBJECT, IntPtr.Zero, new IntPtr(-4), Native.SMTO_ABORTIFHUNG, 1000, out res);
                    Thread.Sleep(250);
                    doc = root.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document));
                    if (doc == null)
                    {
                        IntPtr res2;
                        Native.SendMessageTimeout(hwnd, Native.WM_GETOBJECT, IntPtr.Zero, new IntPtr(-4), Native.SMTO_ABORTIFHUNG, 1000, out res2);
                        Thread.Sleep(700);
                    }
                }
            }
            return root;
        }

        private static string NormalizePath(string raw)
        {
            if (string.IsNullOrWhiteSpace(raw)) return "";
            try
            {
                string full = Path.GetFullPath(raw.Trim());
                if (full.Length > 3 && full.EndsWith("\\")) full = full.TrimEnd('\\');
                return full;
            }
            catch
            {
                return raw.Trim();
            }
        }

        private static bool IsSubpath(string child, string parent)
        {
            string c = NormalizePath(child).ToLowerInvariant();
            string p = NormalizePath(parent).ToLowerInvariant();
            if (string.IsNullOrEmpty(c) || string.IsNullOrEmpty(p)) return false;
            if (c == p) return true;
            string prefix = p.EndsWith("\\") ? p : p + "\\";
            return c.StartsWith(prefix);
        }

        private static string ReadActiveAccountAlias()
        {
            try
            {
                string appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
                string f = Path.Combine(appData, "gemini", "flags", "active_account.json");
                if (File.Exists(f))
                {
                    var obj = Json.Deserialize<Dictionary<string, object>>(File.ReadAllText(f, Encoding.UTF8));
                    if (obj != null && obj.ContainsKey("activeAccountId") && obj["activeAccountId"] != null)
                    {
                        return obj["activeAccountId"].ToString();
                    }
                }
            }
            catch { }
            return "";
        }

        private static List<string> ReadOfficialConnectedFolders()
        {
            var result = new List<string>();
            try
            {
                string appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
                string[] paths =
                {
                    Path.Combine(appData, "gemini", "connected_folders.json"),
                    Path.Combine(appData, "Google", "Gemini", "connected_folders.json"),
                };
                foreach (var p in paths)
                {
                    if (!File.Exists(p)) continue;
                    string raw = File.ReadAllText(p, Encoding.UTF8);
                    object parsed = Json.DeserializeObject(raw);
                    ExtractFolderPaths(parsed, result);
                }
            }
            catch { }
            return result.Select(NormalizePath).Where(x => !string.IsNullOrEmpty(x) && Directory.Exists(x)).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        }

        private static void ExtractFolderPaths(object node, List<string> acc)
        {
            if (node == null) return;
            var s = node as string;
            if (s != null)
            {
                if (Regex.IsMatch(s, @"^[a-zA-Z]:[\\/]")) acc.Add(s);
                return;
            }
            var arr = node as System.Collections.IList;
            if (arr != null)
            {
                foreach (var item in arr) ExtractFolderPaths(item, acc);
                return;
            }
            var dict = node as Dictionary<string, object>;
            if (dict != null)
            {
                foreach (var kv in dict)
                {
                    if (kv.Key.Equals("path", StringComparison.OrdinalIgnoreCase) ||
                        kv.Key.Equals("folderPath", StringComparison.OrdinalIgnoreCase) ||
                        kv.Key.Equals("dir", StringComparison.OrdinalIgnoreCase))
                    {
                        var ps = kv.Value as string;
                        if (!string.IsNullOrWhiteSpace(ps)) acc.Add(ps);
                    }
                    else
                    {
                        ExtractFolderPaths(kv.Value, acc);
                    }
                }
            }
        }

        private static List<string> ReadBridgeRoots()
        {
            var result = new List<string>();
            try
            {
                string f = BridgeRootsFile();
                if (File.Exists(f))
                {
                    var obj = Json.Deserialize<Dictionary<string, object>>(File.ReadAllText(f, Encoding.UTF8));
                    var arr = (obj != null && obj.ContainsKey("roots")) ? (obj["roots"] as System.Collections.IList) : null;
                    if (arr != null)
                    {
                        foreach (var item in arr)
                        {
                            var s = item as string;
                            if (!string.IsNullOrWhiteSpace(s))
                            {
                                result.Add(NormalizePath(s));
                            }
                        }
                    }
                }
            }
            catch { }
            return result.Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        }

        private static void SaveBridgeRoots(List<string> roots)
        {
            string f = BridgeRootsFile();
            Directory.CreateDirectory(Path.GetDirectoryName(f));
            var clean = roots.Select(NormalizePath).Where(x => !string.IsNullOrEmpty(x)).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
            var payload = new Dictionary<string, object>
            {
                { "roots", clean },
                { "updated_at", DateTime.Now.ToString("yyyy-MM-ddTHH:mm:ss") },
            };
            File.WriteAllText(f, Json.Serialize(payload), new UTF8Encoding(false));
        }

        private static Dictionary<string, bool> RecommendedRoots(List<string> connected)
        {
            var roots = new List<string>();
            string env = Environment.GetEnvironmentVariable("GEMINI_APP_RUN_PARENT_ROOTS");
            if (!string.IsNullOrWhiteSpace(env))
            {
                foreach (var part in env.Split(new[] { ';', ',' }, StringSplitOptions.RemoveEmptyEntries))
                {
                    string p = part.Trim();
                    if (!string.IsNullOrEmpty(p)) roots.Add(p);
                }
            }
            if (roots.Count == 0)
            {
                string home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
                roots.Add(Path.Combine(home, "Projects"));
                roots.Add(Path.Combine(home, "work"));
            }
            var map = new Dictionary<string, bool>(StringComparer.OrdinalIgnoreCase);
            foreach (var r in roots)
            {
                map[r] = !string.IsNullOrEmpty(DeepestMatch(r, connected));
            }
            return map;
        }

        private static string DeepestMatch(string targetDir, List<string> mounts)
        {
            string best = "";
            foreach (var m in mounts)
            {
                if (IsSubpath(targetDir, m))
                {
                    if (m.Length > best.Length) best = m;
                }
            }
            return best;
        }

        // ---------------- UIA Interaction Helpers ----------------

        private static string SafeName(AutomationElement el)
        {
            try { return el.Current.Name ?? ""; } catch { return ""; }
        }

        private static string SafeValue(AutomationElement el)
        {
            try
            {
                object pat;
                if (el.TryGetCurrentPattern(ValuePattern.Pattern, out pat))
                {
                    return ((ValuePattern)pat).Current.Value ?? "";
                }
            }
            catch { }
            return "";
        }

        private static Rect SafeRect(AutomationElement el)
        {
            try { return el.Current.BoundingRectangle; } catch { return Rect.Empty; }
        }

        private static bool NameMatchesAny(string name, string[] candidates)
        {
            if (string.IsNullOrWhiteSpace(name)) return false;
            string n = name.Trim();
            foreach (var c in candidates)
            {
                if (n.Equals(c, StringComparison.OrdinalIgnoreCase) || n.IndexOf(c, StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    return true;
                }
            }
            return false;
        }

        private static AutomationElement FindByControlAndNames(AutomationElement root, ControlType ct, string[] names)
        {
            var all = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ct));
            if (all == null) return null;
            AutomationElement fallback = null;
            foreach (AutomationElement el in all)
            {
                string nm = SafeName(el);
                if (string.IsNullOrWhiteSpace(nm)) continue;
                foreach (var c in names)
                {
                    if (nm.Trim().Equals(c, StringComparison.OrdinalIgnoreCase)) return el;
                }
                if (fallback == null && NameMatchesAny(nm, names)) fallback = el;
            }
            return fallback;
        }

        private static bool ActivateElement(AutomationElement el, IntPtr hwnd, bool allowMouseFallback = true)
        {
            if (el == null) return false;
            try
            {
                object pat;
                if (el.TryGetCurrentPattern(InvokePattern.Pattern, out pat))
                {
                    ((InvokePattern)pat).Invoke();
                    return true;
                }
                if (el.TryGetCurrentPattern(TogglePattern.Pattern, out pat))
                {
                    var tp = (TogglePattern)pat;
                    if (tp.Current.ToggleState != ToggleState.On) tp.Toggle();
                    return true;
                }
                if (el.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pat))
                {
                    var ec = (ExpandCollapsePattern)pat;
                    if (ec.Current.ExpandCollapseState == ExpandCollapseState.Collapsed) ec.Expand();
                    else ec.Collapse();
                    return true;
                }
                if (el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pat))
                {
                    ((SelectionItemPattern)pat).Select();
                    return true;
                }
            }
            catch { }

            if (!allowMouseFallback) return false;
            Rect r = SafeRect(el);
            if (r.IsEmpty || double.IsInfinity(r.Left) || r.Width <= 0 || r.Height <= 0) return false;
            EnsureWindowVisible(hwnd);
            Native.POINT orig;
            bool hadOrig = Native.GetCursorPos(out orig);
            int cx = (int)(r.Left + r.Width / 2.0);
            int cy = (int)(r.Top + r.Height / 2.0);
            Native.SetCursorPos(cx, cy);
            Thread.Sleep(60);
            Native.mouse_event(Native.MOUSEEVENTF_LEFTDOWN, 0, 0, 0, UIntPtr.Zero);
            Native.mouse_event(Native.MOUSEEVENTF_LEFTUP, 0, 0, 0, UIntPtr.Zero);
            Thread.Sleep(80);
            if (hadOrig) Native.SetCursorPos(orig.X, orig.Y);
            return true;
        }

        private static void EnsureWindowVisible(IntPtr hwnd)
        {
            if (hwnd == IntPtr.Zero) return;
            if (Native.IsIconic(hwnd))
            {
                Native.ShowWindow(hwnd, Native.SW_RESTORE);
                Thread.Sleep(250);
            }
            Native.SetForegroundWindow(hwnd);
            Thread.Sleep(180);
        }

        private static void RestoreForeground(IntPtr prevHwnd)
        {
            if (prevHwnd != IntPtr.Zero)
            {
                try { Native.SetForegroundWindow(prevHwnd); } catch { }
            }
        }

        private static void EnsureSidebarExpanded(AutomationElement root, IntPtr hwnd)
        {
            if (ListSidebarConversations(root).Count > 0) return;
            var openBtn = FindByControlAndNames(root, ControlType.Button, OpenSidebarNames);
            if (openBtn != null)
            {
                try
                {
                    object pat;
                    if (openBtn.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pat))
                    {
                        var ec = (ExpandCollapsePattern)pat;
                        if (ec.Current.ExpandCollapseState == ExpandCollapseState.Expanded)
                        {
                            return;
                        }
                        if (ec.Current.ExpandCollapseState == ExpandCollapseState.Collapsed)
                        {
                            ec.Expand();
                            Thread.Sleep(500);
                            return;
                        }
                    }
                }
                catch { }
                ActivateElement(openBtn, hwnd, true);
                Thread.Sleep(500);
            }
        }

        private sealed class SidebarConv
        {
            public string ConvId;
            public string Title;
            public string Url;
            public AutomationElement Element;
            public Rect Rect;
        }

        private static List<SidebarConv> ListSidebarConversations(AutomationElement root)
        {
            var list = new List<SidebarConv>();
            Rect wr = SafeRect(root);
            double sidebarMaxX = (!wr.IsEmpty && !double.IsInfinity(wr.Left)) ? (wr.Left + 440.0) : double.PositiveInfinity;
            var links = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Hyperlink));
            if (links == null) return list;
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (AutomationElement lk in links)
            {
                Rect lr = SafeRect(lk);
                // Skip hyperlinks inside the main chat transcript area (right of sidebar)
                if (!lr.IsEmpty && !double.IsInfinity(lr.Left) && lr.Left > sidebarMaxX) continue;
                string val = SafeValue(lk);
                if (string.IsNullOrEmpty(val)) continue;
                var m = ConvUrlRegex.Match(val);
                if (!m.Success) continue;
                string cid = m.Groups[1].Value;
                if (seen.Contains(cid)) continue;
                seen.Add(cid);
                list.Add(new SidebarConv
                {
                    ConvId = cid,
                    Title = SafeName(lk),
                    Url = val,
                    Element = lk,
                    Rect = lr,
                });
            }
            return list;
        }

        private static AutomationElement GetComposerContainer(AutomationElement root)
        {
            var edit = FindComposerEdit(root);
            if (edit == null) return null;
            AutomationElement cur = edit;
            try
            {
                var walker = TreeWalker.ControlViewWalker;
                for (int i = 0; i < 3; i++)
                {
                    var parent = walker.GetParent(cur);
                    if (parent == null || parent.Equals(root) || parent.Equals(AutomationElement.RootElement)) break;
                    cur = parent;
                }
            }
            catch { }
            return cur;
        }

        private static AutomationElement FindComposerButton(AutomationElement root, string[] names)
        {
            // Fast path: search inside composer container first (O(1), avoids scanning chat history)
            var container = GetComposerContainer(root);
            if (container != null)
            {
                var btn = FindByControlAndNames(container, ControlType.Button, names);
                if (btn != null) return btn;
            }
            // Fallback: bounded scan of buttons near the bottom composer bar
            Rect wr = SafeRect(root);
            double minY = (!wr.IsEmpty && !double.IsInfinity(wr.Bottom)) ? (wr.Bottom - 300.0) : double.NegativeInfinity;
            var allBtns = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button));
            if (allBtns == null) return null;
            AutomationElement fallback = null;
            int scanned = 0;
            foreach (AutomationElement el in allBtns)
            {
                if (++scanned > 450) break;
                Rect r = SafeRect(el);
                if (!r.IsEmpty && !double.IsInfinity(r.Top) && r.Top < minY) continue;
                string nm = SafeName(el);
                if (string.IsNullOrWhiteSpace(nm)) continue;
                foreach (var c in names)
                {
                    if (nm.Trim().Equals(c, StringComparison.OrdinalIgnoreCase)) return el;
                }
                if (fallback == null && NameMatchesAny(nm, names)) fallback = el;
            }
            return fallback;
        }

        private static AutomationElement FindComposerEdit(AutomationElement root)
        {
            var edit = FindByControlAndNames(root, ControlType.Edit, PromptInputNames);
            if (edit != null) return edit;
            var allEdits = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit));
            if (allEdits != null && allEdits.Count > 0)
            {
                // Pick the widest visible Edit inside the main web area
                AutomationElement best = null;
                double bestW = 0;
                foreach (AutomationElement e in allEdits)
                {
                    Rect r = SafeRect(e);
                    if (!r.IsEmpty && !double.IsInfinity(r.Width) && r.Width > bestW)
                    {
                        bestW = r.Width;
                        best = e;
                    }
                }
                return best;
            }
            return null;
        }

        private static bool TextIndicatesBackupLimit(string text)
        {
            if (string.IsNullOrEmpty(text)) return false;
            string lower = text.ToLowerInvariant();
            if (lower.Contains("backup can't be completed") ||
                lower.Contains("backup can\u2019t be completed") ||
                lower.Contains("backup limit") ||
                lower.Contains("100,000-file") ||
                lower.Contains("continue without a backup"))
            {
                return true;
            }
            if (text.Contains("无法完成备份") ||
                text.Contains("备份上限") ||
                text.Contains("备份失败") ||
                text.Contains("不备份继续"))
            {
                return true;
            }
            return false;
        }

        private static bool DismissBackupLimitPromptInRoot(AutomationElement root, IntPtr hwnd)
        {
            if (root == null) return false;
            try
            {
                bool foundCard = false;
                Rect wr = SafeRect(root);
                // Bounded reverse scan: backup prompt always appears near the bottom/latest message
                var texts = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Text));
                if (texts != null)
                {
                    int checkedCount = 0;
                    for (int i = texts.Count - 1; i >= 0 && checkedCount < 160; i--)
                    {
                        checkedCount++;
                        if (TextIndicatesBackupLimit(SafeName(texts[i])))
                        {
                            foundCard = true;
                            break;
                        }
                    }
                }
                if (!foundCard)
                {
                    var links = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Hyperlink));
                    if (links != null)
                    {
                        int checkedCount = 0;
                        for (int i = links.Count - 1; i >= 0 && checkedCount < 80; i--)
                        {
                            checkedCount++;
                            string ln = SafeName(links[i]);
                            if (TextIndicatesBackupLimit(ln))
                            {
                                foundCard = true;
                                break;
                            }
                        }
                    }
                }
                if (!foundCard) return false;

                var allBtns = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button));
                if (allBtns != null)
                {
                    for (int i = allBtns.Count - 1; i >= 0; i--)
                    {
                        AutomationElement b = allBtns[i];
                        string bn = SafeName(b).Trim();
                        if (bn.Equals("继续", StringComparison.OrdinalIgnoreCase) ||
                            bn.Equals("Continue", StringComparison.OrdinalIgnoreCase) ||
                            bn.StartsWith("继续", StringComparison.OrdinalIgnoreCase) ||
                            bn.StartsWith("Continue", StringComparison.OrdinalIgnoreCase))
                        {
                            Rect r = SafeRect(b);
                            if (r.IsEmpty || (r.Left > wr.Left + 200 && r.Top > wr.Top + 60))
                            {
                                if (ActivateElement(b, hwnd, false))
                                {
                                    Thread.Sleep(350);
                                    return true;
                                }
                            }
                        }
                    }
                }
            }
            catch { }
            return false;
        }

        private static bool HasStopButton(AutomationElement root)
        {
            var btn = FindComposerButton(root, StopButtonNames);
            if (btn == null) return false;
            Rect r = SafeRect(btn);
            return !r.IsEmpty && !double.IsInfinity(r.Width) && r.Width > 0 && r.Height > 0;
        }

        private static void SendCtrlKey(byte vk)
        {
            Native.keybd_event(Native.VK_CONTROL, 0, 0, UIntPtr.Zero);
            Thread.Sleep(25);
            Native.keybd_event(vk, 0, 0, UIntPtr.Zero);
            Thread.Sleep(25);
            Native.keybd_event(vk, 0, Native.KEYEVENTF_KEYUP, UIntPtr.Zero);
            Thread.Sleep(20);
            Native.keybd_event(Native.VK_CONTROL, 0, Native.KEYEVENTF_KEYUP, UIntPtr.Zero);
        }

        private static void SendEnterKey()
        {
            Native.keybd_event(Native.VK_RETURN, 0, 0, UIntPtr.Zero);
            Thread.Sleep(25);
            Native.keybd_event(Native.VK_RETURN, 0, Native.KEYEVENTF_KEYUP, UIntPtr.Zero);
        }

        private static bool InputPromptAndSend(AutomationElement root, IntPtr hwnd, string prompt)
        {
            var edit = FindComposerEdit(root);
            if (edit == null) return false;

            // Strategy 1: try direct ValuePattern without touching clipboard if single-line short text;
            // for multiline/rich prompts in Chromium contenteditable, clipboard paste with full backup/restore is most reliable.
            bool pasted = false;
            bool singleLineShort = !prompt.Contains("\n") && !prompt.Contains("\r") && prompt.Length <= 200;
            if (singleLineShort)
            {
                try
                {
                    object vpObj;
                    if (edit.TryGetCurrentPattern(ValuePattern.Pattern, out vpObj))
                    {
                        ((ValuePattern)vpObj).SetValue(prompt);
                        Thread.Sleep(250);
                        if (FindByControlAndNames(root, ControlType.Button, SendButtonNames) != null)
                        {
                            pasted = true;
                        }
                    }
                }
                catch { }
            }

            if (!pasted)
            {
                EnsureWindowVisible(hwnd);
                ActivateElement(edit, hwnd, true);
                Thread.Sleep(150);

                string savedClip = null;
                bool hadTextClip = false;
                try
                {
                    if (Clipboard.ContainsText())
                    {
                        savedClip = Clipboard.GetText();
                        hadTextClip = true;
                    }
                }
                catch { }

                try
                {
                    Clipboard.SetText(prompt);
                    Thread.Sleep(80);
                    SendCtrlKey(Native.VK_A);
                    Thread.Sleep(60);
                    SendCtrlKey(Native.VK_V);
                    Thread.Sleep(350);
                    pasted = true;
                }
                finally
                {
                    Thread.Sleep(120);
                    try
                    {
                        if (hadTextClip && savedClip != null) Clipboard.SetText(savedClip);
                    }
                    catch { }
                }
            }

            if (!pasted) return false;

            // Click Send button if visible, else Enter
            var sendBtn = FindComposerButton(root, SendButtonNames);
            if (sendBtn != null)
            {
                if (ActivateElement(sendBtn, hwnd, true))
                {
                    Thread.Sleep(350);
                    return true;
                }
            }
            EnsureWindowVisible(hwnd);
            SendEnterKey();
            Thread.Sleep(350);
            return true;
        }

        private static string ExtractLatestResponseText(AutomationElement root, IntPtr hwnd)
        {
            // Strategy 1: If there is a Copy button on the last assistant message, try copying its clean Markdown
            // while preserving the user's clipboard.
            var allBtns = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button));
            AutomationElement lastCopyBtn = null;
            double maxY = -1;
            if (allBtns != null)
            {
                foreach (AutomationElement b in allBtns)
                {
                    string nm = SafeName(b);
                    if (!NameMatchesAny(nm, CopyButtonNames)) continue;
                    // Exclude code-block copy buttons if named specifically "复制代码" / "Copy code"
                    if (nm.IndexOf("代码", StringComparison.OrdinalIgnoreCase) >= 0 || nm.IndexOf("code", StringComparison.OrdinalIgnoreCase) >= 0) continue;
                    Rect r = SafeRect(b);
                    if (r.IsEmpty || double.IsInfinity(r.Top) || r.Width <= 0) continue;
                    if (r.Top > maxY)
                    {
                        maxY = r.Top;
                        lastCopyBtn = b;
                    }
                }
            }

            if (lastCopyBtn != null)
            {
                string savedClip = null;
                bool hadText = false;
                try
                {
                    if (Clipboard.ContainsText())
                    {
                        savedClip = Clipboard.GetText();
                        hadText = true;
                    }
                }
                catch { }

                string sentinel = "__AG_TURBO_CLIP_SENTINEL_" + Guid.NewGuid().ToString("N") + "__";
                try
                {
                    Clipboard.SetText(sentinel);
                    Thread.Sleep(60);
                    if (ActivateElement(lastCopyBtn, hwnd, false))
                    {
                        for (int waitIdx = 0; waitIdx < 8; waitIdx++)
                        {
                            Thread.Sleep(100);
                            if (Clipboard.ContainsText())
                            {
                                string copied = Clipboard.GetText();
                                if (!string.IsNullOrWhiteSpace(copied) && copied != sentinel)
                                {
                                    return copied.Trim();
                                }
                            }
                        }
                    }
                }
                catch { }
                finally
                {
                    try
                    {
                        if (hadText && savedClip != null) Clipboard.SetText(savedClip);
                    }
                    catch { }
                }
            }

            // Strategy 2: Fallback to collecting visible Text nodes inside the main conversation area
            Rect winRect = SafeRect(root);
            double minContentX = winRect.IsEmpty ? 420 : (winRect.Left + 300);
            double maxContentY = winRect.IsEmpty ? 700 : (winRect.Bottom - 130);
            var texts = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Text));
            var lines = new List<string>();
            if (texts != null)
            {
                foreach (AutomationElement t in texts)
                {
                    Rect r = SafeRect(t);
                    if (r.IsEmpty || double.IsInfinity(r.Left) || r.Width <= 0 || r.Height <= 0) continue;
                    if (r.Left < minContentX || r.Top > maxContentY || r.Top < winRect.Top + 40) continue;
                    string s = SafeName(t).Trim();
                    if (string.IsNullOrEmpty(s)) continue;
                    if (s == "问问 Gemini" || s == "描述任务" || s == "与 Gemini 对话" || s == "Gemini") continue;
                    lines.Add(s);
                }
            }
            // Keep only the latest assistant turn after the last "Gemini 说" / "Gemini said" marker
            int lastAssistantIdx = -1;
            for (int i = 0; i < lines.Count; i++)
            {
                if (lines[i] == "Gemini 说" || lines[i].Equals("Gemini said", StringComparison.OrdinalIgnoreCase))
                {
                    lastAssistantIdx = i;
                }
            }
            if (lastAssistantIdx >= 0 && lastAssistantIdx + 1 < lines.Count)
            {
                lines = lines.Skip(lastAssistantIdx + 1).ToList();
            }
            // Strip trailing Gemini Task/Chat UI chrome labels
            var chromeLabels = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
            {
                "已完成", "接着提问", "已复制到剪贴板", "显示思路", "隐藏思路",
                "Done", "Ask a follow-up", "Copied to clipboard", "Show thinking", "Hide thinking",
            };
            while (lines.Count > 0 && chromeLabels.Contains(lines[lines.Count - 1]))
            {
                lines.RemoveAt(lines.Count - 1);
            }
            return string.Join("\n", lines).Trim();
        }

        // ---------------- Subcommands ----------------

        private static int CmdCheck()
        {
            string exe = FindGeminiExe();
            bool installed = !string.IsNullOrEmpty(exe);
            bool running = IsGeminiRunning();
            var officialFolders = ReadOfficialConnectedFolders();
            var bridgeRoots = ReadBridgeRoots();
            var allFolders = officialFolders.Count > 0 ? officialFolders : bridgeRoots;
            string alias = ReadActiveAccountAlias();

            bool uiaReady = false;
            bool composerReady = false;
            IntPtr hwnd;
            if (running)
            {
                var root = GetGeminiRootElement(out hwnd, true);
                if (root != null)
                {
                    var docs = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document));
                    uiaReady = docs != null && docs.Count > 0;
                    composerReady = FindComposerEdit(root) != null;
                }
            }

            string backendMode = officialFolders.Count > 0 ? "native_folder" : "uia_bridge";

            return Emit(0, installed, installed ? "Windows Gemini Desktop App detected" : "Gemini Desktop App not found", new Dictionary<string, object>
            {
                { "platform", "windows" },
                { "trusted", true },
                { "uia_ready", uiaReady },
                { "composer_ready", composerReady },
                { "gemini_installed", installed },
                { "gemini_exe", exe },
                { "gemini_running", running },
                { "backend_mode", backendMode },
                { "native_connected_folders", officialFolders },
                { "bridge_roots", bridgeRoots },
                { "connected_folders", allFolders },
                { "active_user_alias", alias },
                { "recommended_roots", RecommendedRoots(allFolders) },
            });
        }

        private static int CmdResolveMount(string[] args)
        {
            string target = GetArg(args, "--dir", "");
            if (string.IsNullOrWhiteSpace(target))
            {
                return Emit(2, false, "Missing --dir", null);
            }
            string targetCanon = NormalizePath(target);
            var officialFolders = ReadOfficialConnectedFolders();
            var bridgeRoots = ReadBridgeRoots();
            var allFolders = officialFolders.Count > 0 ? officialFolders : bridgeRoots;
            string alias = ReadActiveAccountAlias();

            // 1. Official Connected Folders take highest precedence
            string officialMatch = DeepestMatch(targetCanon, officialFolders);
            if (!string.IsNullOrEmpty(officialMatch))
            {
                string fmode = NormalizePath(officialMatch).Equals(targetCanon, StringComparison.OrdinalIgnoreCase) ? "exact" : "parent";
                return Emit(0, true, "Matched official connected folder", new Dictionary<string, object>
                {
                    { "folder_mode", fmode },
                    { "backend_mode", "native_folder" },
                    { "mount_dir", officialMatch },
                    { "target_dir", targetCanon },
                    { "connected_folders", officialFolders },
                    { "active_user_alias", alias },
                    { "recommended_roots", RecommendedRoots(allFolders) },
                });
            }

            // 2. Registered Windows UIA bridge roots (or fallback direct bridge if target exists)
            string bridgeMatch = DeepestMatch(targetCanon, bridgeRoots);
            if (!string.IsNullOrEmpty(bridgeMatch))
            {
                return Emit(0, true, "Matched Windows UIA bridge root", new Dictionary<string, object>
                {
                    { "folder_mode", "bridge" },
                    { "backend_mode", "uia_bridge" },
                    { "mount_dir", bridgeMatch },
                    { "target_dir", targetCanon },
                    { "connected_folders", bridgeRoots },
                    { "active_user_alias", alias },
                    { "recommended_roots", RecommendedRoots(allFolders) },
                });
            }

            // If official folders are not yet rolled out on this Windows client, allow direct UIA bridge for existing directories
            if (officialFolders.Count == 0 && Directory.Exists(targetCanon))
            {
                return Emit(0, true, "Windows UIA bridge ready (no official connected folders detected yet)", new Dictionary<string, object>
                {
                    { "folder_mode", "bridge" },
                    { "backend_mode", "uia_bridge" },
                    { "mount_dir", targetCanon },
                    { "target_dir", targetCanon },
                    { "connected_folders", bridgeRoots },
                    { "active_user_alias", alias },
                    { "recommended_roots", RecommendedRoots(allFolders) },
                });
            }

            return Emit(0, true, "Target directory not mounted", new Dictionary<string, object>
            {
                { "folder_mode", "unconnected" },
                { "backend_mode", officialFolders.Count > 0 ? "native_folder" : "uia_bridge" },
                { "mount_dir", "" },
                { "target_dir", targetCanon },
                { "connected_folders", officialFolders.Count > 0 ? officialFolders : bridgeRoots },
                { "active_user_alias", alias },
                { "recommended_roots", RecommendedRoots(allFolders) },
            });
        }

        private static int CmdDump()
        {
            IntPtr hwnd;
            var root = GetGeminiRootElement(out hwnd, true);
            if (root == null)
            {
                Console.Error.WriteLine("Gemini Desktop App main window not found.");
                return 11;
            }
            var all = root.FindAll(TreeScope.Descendants, Condition.TrueCondition);
            Console.WriteLine("HWND=" + hwnd + " Count=" + (all != null ? all.Count : 0));
            if (all != null)
            {
                int limit = Math.Min(all.Count, 250);
                for (int i = 0; i < limit; i++)
                {
                    var el = all[i];
                    try
                    {
                        string ct = el.Current.ControlType.ProgrammaticName.Replace("ControlType.", "");
                        string nm = SafeName(el);
                        string aid = el.Current.AutomationId ?? "";
                        Rect r = SafeRect(el);
                        if (!string.IsNullOrEmpty(nm) || !string.IsNullOrEmpty(aid))
                        {
                            string safeNm = nm.Replace("\r", " ").Replace("\n", " ");
                            if (safeNm.Length > 100) safeNm = safeNm.Substring(0, 100) + "...";
                            Console.WriteLine("[{0}] {1} Name='{2}' Id='{3}' Rect=({4:0},{5:0},{6:0},{7:0})", i, ct, safeNm, aid, r.Left, r.Top, r.Width, r.Height);
                        }
                    }
                    catch { }
                }
            }
            return 0;
        }

        private static int CmdComposerReady()
        {
            IntPtr hwnd;
            bool running = IsGeminiRunning();
            var root = running ? GetGeminiRootElement(out hwnd, true) : null;
            bool ready = root != null && FindComposerEdit(root) != null;
            return Emit(0, true, ready ? "Composer ready" : "Composer not ready", new Dictionary<string, object>
            {
                { "gemini_running", running },
                { "composer_ready", ready },
            });
        }

        private static int CmdReadModel()
        {
            IntPtr hwnd;
            var root = GetGeminiRootElement(out hwnd, true);
            if (root == null)
            {
                return Emit(11, false, "Gemini Desktop App window not found", new Dictionary<string, object>
                {
                    { "model_readable", false },
                    { "model_tier", "" },
                });
            }
            var btns = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button));
            if (btns != null)
            {
                foreach (AutomationElement b in btns)
                {
                    string nm = SafeName(b);
                    if (nm.IndexOf("模式选择器", StringComparison.OrdinalIgnoreCase) >= 0 ||
                        nm.IndexOf("mode picker", StringComparison.OrdinalIgnoreCase) >= 0 ||
                        nm.IndexOf("model picker", StringComparison.OrdinalIgnoreCase) >= 0)
                    {
                        string tier = nm;
                        var m = Regex.Match(nm, @"[“""']([^”""']+)[”""']");
                        if (m.Success) tier = m.Groups[1].Value;
                        return Emit(0, true, "Model tier readable via UIA", new Dictionary<string, object>
                        {
                            { "model_readable", true },
                            { "model_tier", tier },
                            { "raw_label", nm },
                        });
                    }
                }
            }
            return Emit(0, true, "Model selector not visible on current screen", new Dictionary<string, object>
            {
                { "model_readable", false },
                { "model_tier", "" },
            });
        }

        private static int CmdConnectFolder(string[] args)
        {
            string dir = GetArg(args, "--dir", "");
            if (string.IsNullOrWhiteSpace(dir)) return Emit(2, false, "Missing --dir", null);
            string canon = NormalizePath(dir);
            if (!Directory.Exists(canon))
            {
                return Emit(13, false, "Directory does not exist: " + canon, null);
            }
            var official = ReadOfficialConnectedFolders();
            string match = DeepestMatch(canon, official);
            if (!string.IsNullOrEmpty(match))
            {
                string fm = NormalizePath(match).Equals(canon, StringComparison.OrdinalIgnoreCase) ? "exact" : "parent";
                return Emit(0, true, "Directory already connected in Gemini App", new Dictionary<string, object>
                {
                    { "folder_mode", fm },
                    { "backend_mode", "native_folder" },
                    { "mount_dir", match },
                    { "connected_folders", official },
                });
            }
            // Register as Windows UIA bridge root so auto-router & pool immediately recognize it
            var roots = ReadBridgeRoots();
            if (!roots.Any(r => r.Equals(canon, StringComparison.OrdinalIgnoreCase)))
            {
                roots.Add(canon);
                SaveBridgeRoots(roots);
            }
            return Emit(0, true, "Registered Windows UIA bridge root (official Connected Folders not yet rolled out on this client)", new Dictionary<string, object>
            {
                { "folder_mode", "bridge" },
                { "backend_mode", "uia_bridge" },
                { "mount_dir", canon },
                { "connected_folders", roots },
            });
        }

        private static int CmdPreparePoolSlot(string[] args)
        {
            string dir = GetArg(args, "--dir", "");
            if (string.IsNullOrWhiteSpace(dir)) return Emit(2, false, "Missing --dir", null);
            string mountCanon = NormalizePath(dir);

            IntPtr prevHwnd = Native.GetForegroundWindow();
            IntPtr hwnd;
            var root = GetGeminiRootElement(out hwnd, true);
            if (root == null) return Emit(11, false, "Gemini Desktop App main window not found", null);

            EnsureSidebarExpanded(root, hwnd);
            var beforeIds = new HashSet<string>(ListSidebarConversations(root).Select(c => c.ConvId), StringComparer.OrdinalIgnoreCase);

            // Start new chat
            var newChat = FindByControlAndNames(root, ControlType.Hyperlink, NewChatNames)
                       ?? FindByControlAndNames(root, ControlType.Button, NewChatNames);
            if (newChat != null)
            {
                ActivateElement(newChat, hwnd, true);
                Thread.Sleep(700);
            }
            // Try switching to Task mode
            var taskBtn = FindByControlAndNames(root, ControlType.Button, TaskModeNames);
            if (taskBtn != null)
            {
                ActivateElement(taskBtn, hwnd, true);
                Thread.Sleep(450);
            }

            string initPrompt = "[gapp-pool] 并发槽位预热确认（目录: " + mountCanon + "）。请仅简短回复：OK";
            if (!InputPromptAndSend(root, hwnd, initPrompt))
            {
                RestoreForeground(prevHwnd);
                return Emit(14, false, "Failed to input/send pool initialization prompt", null);
            }

            // Wait up to 15s for the new conversation ID to appear in sidebar
            string newConvId = "";
            var sw = Stopwatch.StartNew();
            while (sw.Elapsed.TotalSeconds < 15.0)
            {
                Thread.Sleep(700);
                EnsureSidebarExpanded(root, hwnd);
                var afterList = ListSidebarConversations(root);
                var added = afterList.FirstOrDefault(c => !beforeIds.Contains(c.ConvId));
                if (added != null)
                {
                    newConvId = added.ConvId;
                    break;
                }
            }

            RestoreForeground(prevHwnd);
            if (string.IsNullOrEmpty(newConvId))
            {
                return Emit(13, false, "Timed out waiting for new conversation slot in sidebar", null);
            }

            // Ensure root is registered in bridge roots if official connected folders empty
            var official = ReadOfficialConnectedFolders();
            string folderMode = DeepestMatch(mountCanon, official) != "" ? "parent" : "bridge";
            if (folderMode == "bridge")
            {
                var roots = ReadBridgeRoots();
                if (!roots.Any(r => r.Equals(mountCanon, StringComparison.OrdinalIgnoreCase)))
                {
                    roots.Add(mountCanon);
                    SaveBridgeRoots(roots);
                }
            }

            return Emit(0, true, "Prepared Windows Gemini App pool slot", new Dictionary<string, object>
            {
                { "conv_id", newConvId },
                { "mount_dir", mountCanon },
                { "folder_mode", folderMode },
                { "dispatch_mode", "prepare_pool" },
                { "desktop_restored", true },
                { "active_user_alias", ReadActiveAccountAlias() },
            });
        }

        private static int CmdDispatch(string[] args)
        {
            string dir = GetArg(args, "--dir", "");
            string prompt = ReadPromptArg(args);
            string mountDir = GetArg(args, "--mount-dir", "");
            bool forceNew = HasFlag(args, "--force-new");
            var preferred = GetMultiArg(args, "--preferred-conv");
            var excluded = new HashSet<string>(GetMultiArg(args, "--exclude-conv"), StringComparer.OrdinalIgnoreCase);

            if (string.IsNullOrWhiteSpace(dir) || string.IsNullOrWhiteSpace(prompt))
            {
                return Emit(2, false, "Missing --dir or --prompt/--prompt-file", null);
            }

            string mountCanon = NormalizePath(string.IsNullOrWhiteSpace(mountDir) ? dir : mountDir);
            IntPtr prevHwnd = Native.GetForegroundWindow();
            IntPtr hwnd;
            var root = GetGeminiRootElement(out hwnd, true);
            if (root == null) return Emit(11, false, "Gemini Desktop App main window not found", null);

            var t0 = Stopwatch.StartNew();
            EnsureSidebarExpanded(root, hwnd);
            var convs = ListSidebarConversations(root);
            var beforeIds = new HashSet<string>(convs.Select(c => c.ConvId), StringComparer.OrdinalIgnoreCase);

            string chosenConvId = "";
            string dispatchMode = "new_menu";
            string prevResponseText = "";
            var staleConvIds = new List<string>();

            // Try reusing preferred idle conversation unless --force-new is explicitly set
            if (!forceNew)
            {
                foreach (var prefId in preferred)
                {
                    if (excluded.Contains(prefId)) continue;
                    var match = convs.FirstOrDefault(c => c.ConvId.Equals(prefId, StringComparison.OrdinalIgnoreCase));
                    if (match == null)
                    {
                        // Preferred pool slot no longer exists in sidebar -> report as stale ghost slot
                        if (!staleConvIds.Contains(prefId)) staleConvIds.Add(prefId);
                        continue;
                    }
                    ActivateElement(match.Element, hwnd, true);
                    Thread.Sleep(800);
                    DismissBackupLimitPromptInRoot(root, hwnd);
                    if (!HasStopButton(root))
                    {
                        chosenConvId = match.ConvId;
                        dispatchMode = "reuse";
                        prevResponseText = ExtractLatestResponseText(root, hwnd);
                        break;
                    }
                }
            }

            // Otherwise create a fresh 0-turn conversation (always taken when --force-new is set)
            if (string.IsNullOrEmpty(chosenConvId))
            {
                var newChat = FindByControlAndNames(root, ControlType.Hyperlink, NewChatNames)
                           ?? FindByControlAndNames(root, ControlType.Button, NewChatNames);
                if (newChat != null)
                {
                    ActivateElement(newChat, hwnd, true);
                    Thread.Sleep(700);
                }
                var taskBtn = FindByControlAndNames(root, ControlType.Button, TaskModeNames);
                if (taskBtn != null)
                {
                    ActivateElement(taskBtn, hwnd, true);
                    Thread.Sleep(450);
                }
            }

            if (!InputPromptAndSend(root, hwnd, prompt))
            {
                RestoreForeground(prevHwnd);
                return Emit(14, false, "Failed to input or send prompt to Gemini Desktop App", new Dictionary<string, object>
                {
                    { "stale_conv_ids", staleConvIds },
                });
            }
            Thread.Sleep(350);
            bool backupSkipped = DismissBackupLimitPromptInRoot(root, hwnd);

            if (string.IsNullOrEmpty(chosenConvId))
            {
                var sw = Stopwatch.StartNew();
                while (sw.Elapsed.TotalSeconds < 12.0)
                {
                    Thread.Sleep(600);
                    EnsureSidebarExpanded(root, hwnd);
                    var afterList = ListSidebarConversations(root);
                    var added = afterList.FirstOrDefault(c => !beforeIds.Contains(c.ConvId));
                    if (added != null)
                    {
                        chosenConvId = added.ConvId;
                        break;
                    }
                }
            }

            RestoreForeground(prevHwnd);
            if (string.IsNullOrEmpty(chosenConvId))
            {
                return Emit(13, false, "Timed out waiting for conversation ID in sidebar (if first-time Task onboarding dialog appeared, click Continue once)", new Dictionary<string, object>
                {
                    { "conv_id", "" },
                    { "mount_dir", mountCanon },
                    { "dispatch_mode", dispatchMode },
                    { "stale_conv_ids", staleConvIds },
                    { "desktop_restored", true },
                });
            }
            var official = ReadOfficialConnectedFolders();
            string folderMode = DeepestMatch(mountCanon, official) != "" ? "parent" : "bridge";

            return Emit(0, true, "Dispatched prompt to Windows Gemini Desktop App", new Dictionary<string, object>
            {
                { "conv_id", chosenConvId },
                { "backup_skipped", backupSkipped },
                { "mount_dir", mountCanon },
                { "folder_mode", folderMode },
                { "dispatch_mode", dispatchMode },
                { "force_new", forceNew },
                { "stale_conv_ids", staleConvIds },
                { "prev_response_text", prevResponseText },
                { "foreground_sec", Math.Round(t0.Elapsed.TotalSeconds, 2) },
                { "desktop_restored", true },
                { "active_user_alias", ReadActiveAccountAlias() },
            });
        }

        private static int CmdConvStatus(string[] args)
        {
            string convId = GetArg(args, "--conv-id", "");
            bool allowTool = HasFlag(args, "--allow-tool-confirmation");
            if (string.IsNullOrWhiteSpace(convId)) return Emit(2, false, "Missing --conv-id", null);

            IntPtr hwnd;
            var root = GetGeminiRootElement(out hwnd, true);
            if (root == null) return Emit(11, false, "Gemini Desktop App main window not found", null);

            EnsureSidebarExpanded(root, hwnd);
            var convs = ListSidebarConversations(root);
            var target = convs.FirstOrDefault(c => c.ConvId.Equals(convId, StringComparison.OrdinalIgnoreCase));
            if (target == null)
            {
                return Emit(0, true, "Conversation not found in sidebar", new Dictionary<string, object>
                {
                    { "conv_found", false },
                    { "in_progress", false },
                    { "needs_attention", false },
                    { "has_stop_button", false },
                });
            }

            // Switch to conversation via InvokePattern (no focus steal!)
            ActivateElement(target.Element, hwnd, false);
            Thread.Sleep(550);

            bool hasStop = HasStopButton(root);
            bool toolAllowed = false;
            bool needsAttention = false;

            if (allowTool && DismissBackupLimitPromptInRoot(root, hwnd))
            {
                toolAllowed = true;
                hasStop = HasStopButton(root);
            }

            // Exact match only for tool confirmation buttons to avoid false clicks on unrelated buttons
            AutomationElement allowBtn = null;
            var allBtns = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button));
            if (allBtns != null)
            {
                foreach (AutomationElement b in allBtns)
                {
                    string bn = SafeName(b).Trim();
                    if (bn.Equals("允许", StringComparison.OrdinalIgnoreCase) || bn.Equals("Allow", StringComparison.OrdinalIgnoreCase))
                    {
                        allowBtn = b;
                        break;
                    }
                }
            }
            if (allowBtn != null)
            {
                // Avoid matching generic top-level/modal close buttons; only match inside main web area
                Rect r = SafeRect(allowBtn);
                Rect wr = SafeRect(root);
                if (!r.IsEmpty && r.Left > wr.Left + 250 && r.Top > wr.Top + 80)
                {
                    needsAttention = true;
                    if (allowTool && ActivateElement(allowBtn, hwnd, false))
                    {
                        toolAllowed = true;
                        needsAttention = false;
                    }
                }
            }

            return Emit(0, true, "Conversation status queried", new Dictionary<string, object>
            {
                { "conv_found", true },
                { "conv_id", convId },
                { "sidebar_desc", target.Title },
                { "has_stop_button", hasStop },
                { "in_progress", hasStop },
                { "sidebar_busy", hasStop },
                { "needs_attention", needsAttention },
                { "tool_allowed", toolAllowed },
            });
        }

        private static int CmdReadResponse(string[] args)
        {
            string convId = GetArg(args, "--conv-id", "");
            if (string.IsNullOrWhiteSpace(convId)) return Emit(2, false, "Missing --conv-id", null);

            IntPtr hwnd;
            var root = GetGeminiRootElement(out hwnd, true);
            if (root == null) return Emit(11, false, "Gemini Desktop App main window not found", null);

            EnsureSidebarExpanded(root, hwnd);
            var convs = ListSidebarConversations(root);
            var target = convs.FirstOrDefault(c => c.ConvId.Equals(convId, StringComparison.OrdinalIgnoreCase));
            if (target == null)
            {
                return Emit(0, true, "Conversation not found", new Dictionary<string, object>
                {
                    { "conv_found", false },
                    { "in_progress", false },
                    { "response_text", "" },
                });
            }

            ActivateElement(target.Element, hwnd, false);
            Thread.Sleep(600);
            bool hasStop = HasStopButton(root);
            string text = hasStop ? "" : ExtractLatestResponseText(root, hwnd);

            return Emit(0, true, "Read response from Gemini Desktop App", new Dictionary<string, object>
            {
                { "conv_found", true },
                { "conv_id", convId },
                { "in_progress", hasStop },
                { "has_stop_button", hasStop },
                { "response_text", text },
                { "response_len", text.Length },
            });
        }

        private static int CmdContinueConv(string[] args)
        {
            string convId = GetArg(args, "--conv-id", "");
            string prompt = ReadPromptArg(args);
            if (string.IsNullOrWhiteSpace(convId) || string.IsNullOrWhiteSpace(prompt))
            {
                return Emit(2, false, "Missing --conv-id or --prompt/--prompt-file", null);
            }

            IntPtr prevHwnd = Native.GetForegroundWindow();
            IntPtr hwnd;
            var root = GetGeminiRootElement(out hwnd, true);
            if (root == null) return Emit(11, false, "Gemini Desktop App main window not found", null);

            EnsureSidebarExpanded(root, hwnd);
            var target = ListSidebarConversations(root).FirstOrDefault(c => c.ConvId.Equals(convId, StringComparison.OrdinalIgnoreCase));
            if (target == null)
            {
                return Emit(0, true, "Conversation not found", new Dictionary<string, object>
                {
                    { "conv_found", false },
                    { "continued", false },
                });
            }

            ActivateElement(target.Element, hwnd, true);
            Thread.Sleep(700);
            if (HasStopButton(root))
            {
                RestoreForeground(prevHwnd);
                return Emit(0, true, "Conversation still in progress", new Dictionary<string, object>
                {
                    { "conv_found", true },
                    { "continued", false },
                    { "in_progress", true },
                });
            }

            string prevResponseText = ExtractLatestResponseText(root, hwnd);
            bool sent = InputPromptAndSend(root, hwnd, prompt);
            RestoreForeground(prevHwnd);
            return Emit(sent ? 0 : 14, sent, sent ? "Continued conversation" : "Failed to send continue prompt", new Dictionary<string, object>
            {
                { "conv_found", true },
                { "continued", sent },
                { "in_progress", false },
                { "prev_response_text", prevResponseText },
            });
        }

        private static int CmdStopConv(string[] args)
        {
            string convId = GetArg(args, "--conv-id", "");
            if (string.IsNullOrWhiteSpace(convId)) return Emit(2, false, "Missing --conv-id", null);

            IntPtr hwnd;
            var root = GetGeminiRootElement(out hwnd, true);
            if (root == null) return Emit(11, false, "Gemini Desktop App main window not found", null);

            EnsureSidebarExpanded(root, hwnd);
            var target = ListSidebarConversations(root).FirstOrDefault(c => c.ConvId.Equals(convId, StringComparison.OrdinalIgnoreCase));
            if (target == null)
            {
                return Emit(0, true, "Conversation not found", new Dictionary<string, object>
                {
                    { "conv_found", false },
                    { "stopped", false },
                });
            }

            ActivateElement(target.Element, hwnd, false);
            Thread.Sleep(500);
            var stopBtn = FindByControlAndNames(root, ControlType.Button, StopButtonNames);
            bool stopped = false;
            if (stopBtn != null)
            {
                stopped = ActivateElement(stopBtn, hwnd, true);
                Thread.Sleep(400);
            }
            bool stillRunning = HasStopButton(root);
            return Emit(0, true, stopped ? "Clicked stop button" : "No active stop button", new Dictionary<string, object>
            {
                { "conv_found", true },
                { "stopped", stopped || !stillRunning },
                { "in_progress", stillRunning },
                { "has_stop_button", stillRunning },
            });
        }

        private static int CmdDismissBackupPrompt()
        {
            bool running = IsGeminiRunning();
            bool skipped = false;
            if (running)
            {
                IntPtr hwnd;
                var root = GetGeminiRootElement(out hwnd, false);
                if (root != null)
                {
                    skipped = DismissBackupLimitPromptInRoot(root, hwnd);
                }
            }
            return Emit(0, true, skipped ? "Dismissed backup limit prompt" : "Checked backup prompt", new Dictionary<string, object>
            {
                { "gemini_running", running },
                { "backup_skipped", skipped },
            });
        }

        private static int CmdRenameConv(string[] args)
        {
            string convId = GetArg(args, "--conv-id", "");
            string title = GetArg(args, "--title", "");
            if (string.IsNullOrWhiteSpace(convId) || string.IsNullOrWhiteSpace(title))
            {
                return Emit(2, false, "Missing --conv-id or --title", null);
            }
            // Best-effort non-fatal on Windows until rename dialog selectors are stabilized
            return Emit(0, true, "Rename skipped in safe mode on Windows", new Dictionary<string, object>
            {
                { "conv_found", true },
                { "renamed", false },
                { "conv_title", title },
            });
        }

        private static int CmdSelfTestPaths(string[] args)
        {
            bool ok1 = IsSubpath(@"e:\code\my-app", @"E:\Code");
            bool ok2 = IsSubpath(@"E:\Code", @"e:\code\");
            bool ok3 = IsSubpath(@"E:\Code\sub", @"E:\");
            bool ok4 = !IsSubpath(@"D:\Other", @"E:\Code");
            bool allOk = ok1 && ok2 && ok3 && ok4;
            return Emit(allOk ? 0 : 1, allOk, allOk ? "Self-test paths passed" : "Self-test paths failed", new Dictionary<string, object>
            {
                { "checks", new[] { ok1, ok2, ok3, ok4 } },
            });
        }

        private static int CmdListSidebar()
        {
            IntPtr hwnd;
            var root = GetGeminiRootElement(out hwnd, false);
            var ids = new List<string>();
            if (root != null)
            {
                foreach (var item in ListSidebarConversations(root))
                {
                    if (!string.IsNullOrEmpty(item.ConvId)) ids.Add(item.ConvId);
                }
            }
            var official = ReadOfficialConnectedFolders();
            var bridge = ReadBridgeRoots();
            var all = official.Count > 0 ? official : bridge;
            return Emit(0, true, "Sidebar snapshot ready", new Dictionary<string, object>
            {
                { "trusted", true },
                { "gemini_installed", !string.IsNullOrEmpty(FindGeminiExe()) },
                { "gemini_running", IsGeminiRunning() },
                { "connected_folders", all },
                { "sidebar_ids", ids },
                { "active_user_alias", ReadActiveAccountAlias() },
            });
        }

        private static int CmdUserIdleSec()
        {
            double idleSec = GetUserIdleSec();
            bool locked = IsScreenLocked();
            return Emit(0, true, "ok", new Dictionary<string, object>
            {
                { "idle_sec", idleSec },
                { "user_idle_sec", idleSec },
                { "screen_locked", locked },
            });
        }

        private static AutomationElement FindDeleteActionInMenu(AutomationElement root)
        {
            var menuItems = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.MenuItem));
            if (menuItems != null)
            {
                foreach (AutomationElement mi in menuItems)
                {
                    if (NameMatchesAny(SafeName(mi), DeleteMenuNames)) return mi;
                }
            }
            var btns = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button));
            if (btns != null)
            {
                foreach (AutomationElement b in btns)
                {
                    string nm = SafeName(b).Trim();
                    if (NameMatchesAny(nm, CancelButtonNames)) continue;
                    foreach (var d in DeleteMenuNames)
                    {
                        if (nm.Equals(d, StringComparison.OrdinalIgnoreCase)) return b;
                    }
                }
            }
            return null;
        }

        private static AutomationElement FindDeleteConfirmButton(AutomationElement root)
        {
            Rect wr = SafeRect(root);
            var btns = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button));
            if (btns == null) return null;
            AutomationElement fallback = null;
            for (int i = btns.Count - 1; i >= 0; i--)
            {
                AutomationElement b = btns[i];
                string nm = SafeName(b).Trim();
                if (string.IsNullOrEmpty(nm) || NameMatchesAny(nm, CancelButtonNames)) continue;
                bool matched = false;
                foreach (var c in DeleteConfirmNames)
                {
                    if (nm.Equals(c, StringComparison.OrdinalIgnoreCase))
                    {
                        matched = true;
                        break;
                    }
                }
                if (!matched) continue;
                Rect r = SafeRect(b);
                // Prefer dialog confirmation buttons inside the main content area (not sidebar)
                if (!r.IsEmpty && !double.IsInfinity(r.Left) && !wr.IsEmpty && r.Left > wr.Left + 220)
                {
                    return b;
                }
                if (fallback == null) fallback = b;
            }
            return fallback;
        }

        private static int CmdDeleteConv(string[] args)
        {
            string convId = GetArg(args, "--conv-id", "");
            if (string.IsNullOrWhiteSpace(convId))
            {
                return Emit(2, false, "Missing --conv-id", new Dictionary<string, object>
                {
                    { "conv_id", convId },
                    { "deleted", false },
                });
            }

            IntPtr prevHwnd = Native.GetForegroundWindow();
            IntPtr hwnd;
            var root = GetGeminiRootElement(out hwnd, true);
            if (root == null)
            {
                return Emit(11, false, "Gemini Desktop App main window not found", new Dictionary<string, object>
                {
                    { "conv_id", convId },
                    { "deleted", false },
                });
            }

            EnsureSidebarExpanded(root, hwnd);
            var convs = ListSidebarConversations(root);
            var target = convs.FirstOrDefault(c => c.ConvId.Equals(convId, StringComparison.OrdinalIgnoreCase));
            if (target == null)
            {
                return Emit(0, true, "Conversation not found in sidebar (already absent)", new Dictionary<string, object>
                {
                    { "conv_id", convId },
                    { "conv_found", false },
                    { "deleted", true },
                });
            }

            // Safety check: select conversation and refuse deletion if it is currently generating (busy)
            ActivateElement(target.Element, hwnd, false);
            Thread.Sleep(450);
            if (HasStopButton(root))
            {
                RestoreForeground(prevHwnd);
                return Emit(14, false, "Conversation is busy; refusing to delete", new Dictionary<string, object>
                {
                    { "conv_id", convId },
                    { "conv_found", true },
                    { "in_progress", true },
                    { "deleted", false },
                });
            }

            // Re-locate sidebar target rect in case list shifted
            convs = ListSidebarConversations(root);
            target = convs.FirstOrDefault(c => c.ConvId.Equals(convId, StringComparison.OrdinalIgnoreCase));
            if (target == null)
            {
                RestoreForeground(prevHwnd);
                return Emit(0, true, "Conversation already removed", new Dictionary<string, object>
                {
                    { "conv_id", convId },
                    { "conv_found", false },
                    { "deleted", true },
                });
            }

            Rect wr = SafeRect(root);
            Rect tr = target.Rect;
            double sidebarMaxX = (!wr.IsEmpty && !double.IsInfinity(wr.Left)) ? (wr.Left + 440.0) : double.PositiveInfinity;

            Func<AutomationElement> findRowActionBtn = () =>
            {
                var btns = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button));
                if (btns == null) return null;
                AutomationElement best = null;
                double bestDy = 999;
                foreach (AutomationElement b in btns)
                {
                    Rect br = SafeRect(b);
                    if (br.IsEmpty || double.IsInfinity(br.Left) || br.Width <= 0 || br.Height <= 0) continue;
                    if (br.Left > sidebarMaxX) continue;
                    if (!tr.IsEmpty && !double.IsInfinity(tr.Top))
                    {
                        double dy = Math.Abs((br.Top + br.Height / 2.0) - (tr.Top + tr.Height / 2.0));
                        if (dy > 28) continue;
                        string nm = SafeName(b);
                        if (NameMatchesAny(nm, MoreOptionsNames) || NameMatchesAny(nm, DeleteMenuNames))
                        {
                            if (dy < bestDy)
                            {
                                bestDy = dy;
                                best = b;
                            }
                        }
                    }
                }
                return best;
            };

            Native.POINT origCursor;
            bool hadOrigCursor = Native.GetCursorPos(out origCursor);

            try
            {
                var actionBtn = findRowActionBtn();
                if (actionBtn == null && !tr.IsEmpty && !double.IsInfinity(tr.Left) && tr.Width > 0 && tr.Height > 0)
                {
                    // Hover over the sidebar item to reveal the row's "More options" button
                    EnsureWindowVisible(hwnd);
                    int hx = (int)(tr.Left + Math.Max(20, tr.Width - 18));
                    int hy = (int)(tr.Top + tr.Height / 2.0);
                    Native.SetCursorPos(hx, hy);
                    Thread.Sleep(260);
                    actionBtn = findRowActionBtn();
                }

                bool menuOpened = false;
                if (actionBtn != null)
                {
                    menuOpened = ActivateElement(actionBtn, hwnd, true);
                    Thread.Sleep(320);
                }
                else if (!tr.IsEmpty && !double.IsInfinity(tr.Left) && tr.Width > 0 && tr.Height > 0)
                {
                    // Fallback: right-click the sidebar conversation item
                    EnsureWindowVisible(hwnd);
                    int rx = (int)(tr.Left + tr.Width / 2.0);
                    int ry = (int)(tr.Top + tr.Height / 2.0);
                    Native.SetCursorPos(rx, ry);
                    Thread.Sleep(60);
                    Native.mouse_event(Native.MOUSEEVENTF_RIGHTDOWN, 0, 0, 0, UIntPtr.Zero);
                    Native.mouse_event(Native.MOUSEEVENTF_RIGHTUP, 0, 0, 0, UIntPtr.Zero);
                    Thread.Sleep(350);
                    menuOpened = true;
                }

                if (menuOpened)
                {
                    var delItem = FindDeleteActionInMenu(root);
                    if (delItem != null)
                    {
                        ActivateElement(delItem, hwnd, true);
                        Thread.Sleep(380);
                    }
                }

                // Handle confirmation dialog ("Delete" / "删除") if it appears
                var swConfirm = Stopwatch.StartNew();
                while (swConfirm.Elapsed.TotalSeconds < 2.0)
                {
                    var confirmBtn = FindDeleteConfirmButton(root);
                    if (confirmBtn != null)
                    {
                        ActivateElement(confirmBtn, hwnd, true);
                        Thread.Sleep(350);
                        break;
                    }
                    // Maybe already deleted without confirmation
                    var checkNow = ListSidebarConversations(root);
                    if (!checkNow.Any(c => c.ConvId.Equals(convId, StringComparison.OrdinalIgnoreCase)))
                    {
                        break;
                    }
                    Thread.Sleep(180);
                }

                // Verify conversation disappears from sidebar
                bool disappeared = false;
                var swVerify = Stopwatch.StartNew();
                while (swVerify.Elapsed.TotalSeconds < 4.0)
                {
                    var afterList = ListSidebarConversations(root);
                    if (!afterList.Any(c => c.ConvId.Equals(convId, StringComparison.OrdinalIgnoreCase)))
                    {
                        disappeared = true;
                        break;
                    }
                    Thread.Sleep(250);
                }

                return Emit(disappeared ? 0 : 14, disappeared, disappeared ? "Conversation deleted from sidebar" : "Failed to verify conversation deletion from sidebar", new Dictionary<string, object>
                {
                    { "conv_id", convId },
                    { "conv_found", true },
                    { "deleted", disappeared },
                });
            }
            finally
            {
                if (hadOrigCursor)
                {
                    try { Native.SetCursorPos(origCursor.X, origCursor.Y); } catch { }
                }
                RestoreForeground(prevHwnd);
            }
        }

        private static string QuoteWinArg(string arg)
        {
            if (string.IsNullOrEmpty(arg)) return "\"\"";
            if (arg.IndexOfAny(new[] { ' ', '\t', '\n', '\v', '"' }) < 0) return arg;
            var sb = new StringBuilder();
            sb.Append('"');
            int backslashes = 0;
            foreach (char c in arg)
            {
                if (c == '\\') { backslashes++; }
                else if (c == '"') { sb.Append('\\', backslashes * 2 + 1); sb.Append('"'); backslashes = 0; }
                else { if (backslashes > 0) { sb.Append('\\', backslashes); backslashes = 0; } sb.Append(c); }
            }
            if (backslashes > 0) sb.Append('\\', backslashes * 2);
            sb.Append('"');
            return sb.ToString();
        }

        private static int CmdDaemon(string[] args)
        {
            string rawPipe = GetArg(args, "--pipe", "");
            if (string.IsNullOrWhiteSpace(rawPipe))
            {
                string user = (Environment.UserName ?? "user").Trim();
                rawPipe = "gemini-desktop-bridge-" + Regex.Replace(user, "[^A-Za-z0-9_-]", "_");
            }
            string pipeName = rawPipe.StartsWith(@"\\.\pipe\", StringComparison.OrdinalIgnoreCase)
                ? rawPipe.Substring(@"\\.\pipe\".Length)
                : rawPipe;

            var utf8NoBom = new UTF8Encoding(false);
            var selfExe = Assembly.GetExecutingAssembly().Location;
            var allowed = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
            {
                "check", "resolve-mount", "dump", "composer-ready", "read-model",
                "connect-folder", "prepare-pool-slot", "dispatch", "conv-status",
                "read-response", "continue-conv", "stop-conv", "click-stop",
                "dismiss-backup-prompt", "rename-conv", "list-sidebar", "self-test-paths",
                "user-idle-sec", "delete-conv"
            };
            var writeCommands = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
            {
                "connect-folder", "prepare-pool-slot", "dispatch", "continue-conv",
                "stop-conv", "click-stop", "rename-conv", "delete-conv"
            };

            var ps = new PipeSecurity();
            var curUser = WindowsIdentity.GetCurrent().User;
            if (curUser != null)
            {
                ps.AddAccessRule(new PipeAccessRule(curUser, PipeAccessRights.FullControl, AccessControlType.Allow));
            }

            DaemonStopping = false;
            bool createdMutex = false;
            using (var singleInstanceMutex = new Mutex(true, "Local\\" + pipeName + ".lock", out createdMutex))
            {
                if (!createdMutex)
                {
                    return Emit(0, true, "daemon already running", new Dictionary<string, object> { { "daemon_mode", true } });
                }

                while (!DaemonStopping)
                {
                    NamedPipeServerStream server = null;
                    try
                    {
                        server = new NamedPipeServerStream(
                            pipeName,
                            PipeDirection.InOut,
                            NamedPipeServerStream.MaxAllowedServerInstances,
                            PipeTransmissionMode.Byte,
                            PipeOptions.Asynchronous,
                            65536,
                            65536,
                            ps);

                        server.WaitForConnection();
                        if (DaemonStopping)
                        {
                            try { server.Dispose(); } catch { }
                            break;
                        }

                        var clientPipe = server;
                        server = null; // Ownership transferred to worker thread

                        ThreadPool.QueueUserWorkItem(_ =>
                        {
                            var jss = new JavaScriptSerializer { MaxJsonLength = 16 * 1024 * 1024 };
                            bool shouldExit = false;
                            try
                            {
                                using (clientPipe)
                                using (var reader = new StreamReader(clientPipe, utf8NoBom, false, 8192, true))
                                using (var writer = new StreamWriter(clientPipe, utf8NoBom, 8192, true) { AutoFlush = true })
                                {
                                    string line = reader.ReadLine();
                                    int exitCode = 2;
                                    string stdoutPayload = "{\"ok\":false,\"code\":2,\"error\":\"invalid JSON request\"}";

                                    if (!string.IsNullOrWhiteSpace(line))
                                    {
                                        try
                                        {
                                            var req = jss.DeserializeObject(line) as Dictionary<string, object>;
                                            string reqCmd = req != null && req.ContainsKey("cmd") ? Convert.ToString(req["cmd"]) ?? "" : "";
                                            double reqTimeout = req != null && req.ContainsKey("timeout_sec") ? Convert.ToDouble(req["timeout_sec"]) : 45.0;
                                            var reqArgs = new List<string>();
                                            System.Collections.IList arr = (req != null && req.ContainsKey("args")) ? (req["args"] as System.Collections.IList) : null;
                                            if (arr != null)
                                            {
                                                foreach (var o in arr) reqArgs.Add(Convert.ToString(o) ?? "");
                                            }

                                            // Fast-path probes: in-memory, zero subprocess, zero UI lock (never head-of-line blocked)
                                            if (reqCmd.Equals("ping", StringComparison.OrdinalIgnoreCase))
                                            {
                                                double idleSec = GetUserIdleSec();
                                                bool screenLocked = IsScreenLocked();
                                                exitCode = 0;
                                                stdoutPayload = jss.Serialize(new Dictionary<string, object>
                                                {
                                                    { "ok", true },
                                                    { "code", 0 },
                                                    { "message", "pong" },
                                                    { "trusted", true },
                                                    { "gemini_installed", !string.IsNullOrEmpty(FindGeminiExe()) },
                                                    { "gemini_running", IsGeminiRunning() },
                                                    { "active_user_alias", ReadActiveAccountAlias() },
                                                    { "user_idle_sec", idleSec },
                                                    { "idle_sec", idleSec },
                                                    { "screen_locked", screenLocked },
                                                    { "daemon_pid", Process.GetCurrentProcess().Id },
                                                    { "daemon_mode", true },
                                                });
                                            }
                                            else if (reqCmd.Equals("user-idle-sec", StringComparison.OrdinalIgnoreCase))
                                            {
                                                double idleSec = GetUserIdleSec();
                                                bool screenLocked = IsScreenLocked();
                                                exitCode = 0;
                                                stdoutPayload = jss.Serialize(new Dictionary<string, object>
                                                {
                                                    { "ok", true },
                                                    { "code", 0 },
                                                    { "message", "ok" },
                                                    { "idle_sec", idleSec },
                                                    { "user_idle_sec", idleSec },
                                                    { "screen_locked", screenLocked },
                                                    { "daemon_mode", true },
                                                });
                                            }
                                            else if (reqCmd.Equals("shutdown", StringComparison.OrdinalIgnoreCase))
                                            {
                                                exitCode = 0;
                                                stdoutPayload = "{\"ok\":true,\"code\":0,\"message\":\"shutting down\"}";
                                                shouldExit = true;
                                                DaemonStopping = true;
                                            }
                                            else if (allowed.Contains(reqCmd))
                                            {
                                                Func<Tuple<int, string>> runSub = () =>
                                                {
                                                    var allArgs = new List<string> { reqCmd };
                                                    allArgs.AddRange(reqArgs);
                                                    var psi = new ProcessStartInfo
                                                    {
                                                        FileName = selfExe,
                                                        Arguments = string.Join(" ", allArgs.Select(QuoteWinArg)),
                                                        UseShellExecute = false,
                                                        RedirectStandardOutput = true,
                                                        RedirectStandardError = true,
                                                        CreateNoWindow = true,
                                                        StandardOutputEncoding = utf8NoBom,
                                                        StandardErrorEncoding = utf8NoBom,
                                                    };
                                                    using (var p = Process.Start(psi))
                                                    {
                                                        var outBuf = new StringBuilder();
                                                        p.OutputDataReceived += (s, ev) => { if (ev.Data != null) outBuf.AppendLine(ev.Data); };
                                                        p.ErrorDataReceived += (s, ev) => { };
                                                        p.BeginOutputReadLine();
                                                        p.BeginErrorReadLine();
                                                        int waitMs = Math.Max(2000, Math.Min((int)(reqTimeout * 1000.0), 120000));
                                                        if (!p.WaitForExit(waitMs))
                                                        {
                                                            try { p.Kill(); } catch { }
                                                            return Tuple.Create(14, "{\"ok\":false,\"code\":14,\"error\":\"daemon subcommand timed out\"}");
                                                        }
                                                        p.WaitForExit();
                                                        return Tuple.Create(p.ExitCode, outBuf.ToString().Trim());
                                                    }
                                                };

                                                Tuple<int, string> subRes;
                                                if (writeCommands.Contains(reqCmd))
                                                {
                                                    // Serialize mutating UI actions so they don't fight over focus/sidebar,
                                                    // while ping/user-idle-sec/read-only probes remain completely non-blocking.
                                                    lock (UiWriteLock)
                                                    {
                                                        subRes = runSub();
                                                    }
                                                }
                                                else
                                                {
                                                    subRes = runSub();
                                                }
                                                exitCode = subRes.Item1;
                                                stdoutPayload = subRes.Item2;
                                            }
                                            else
                                            {
                                                exitCode = 2;
                                                stdoutPayload = "{\"ok\":false,\"code\":2,\"error\":\"daemon unsupported cmd\"}";
                                            }
                                        }
                                        catch (Exception ex)
                                        {
                                            exitCode = 14;
                                            stdoutPayload = jss.Serialize(new Dictionary<string, object> { { "ok", false }, { "code", 14 }, { "error", ex.Message } });
                                        }
                                    }

                                    var resp = jss.Serialize(new Dictionary<string, object>
                                    {
                                        { "exit_code", exitCode },
                                        { "stdout", stdoutPayload },
                                    });
                                    writer.WriteLine(resp);
                                    try { clientPipe.WaitForPipeDrain(); } catch { }
                                }
                            }
                            catch { }

                            if (shouldExit)
                            {
                                // Wake the accept loop so it exits cleanly and releases the single-instance mutex
                                try
                                {
                                    using (var wake = new NamedPipeClientStream(".", pipeName, PipeDirection.InOut))
                                    {
                                        wake.Connect(300);
                                    }
                                }
                                catch { }
                            }
                        });
                    }
                    catch
                    {
                        if (server != null)
                        {
                            try { server.Dispose(); } catch { }
                        }
                        if (!DaemonStopping) Thread.Sleep(50);
                    }
                }
                return 0;
            }
        }
    }
}
