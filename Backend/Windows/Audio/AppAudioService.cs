using NAudio.CoreAudioApi;
using NAudio.CoreAudioApi.Interfaces;
using Serilog;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

namespace ScreenLoop.Backend.Windows.Audio
{
    /// <summary>
    /// An app to capture: its exe name, a display name, and the window string OBS matches it by.
    /// Pid is set when it is captured by process instead: then Exe is that process's exe, and
    /// Key ("app.exe>msedgewebview2.exe") stays the same when the app restarts.
    /// </summary>
    internal record AudioApp(string Exe, string Name, string ObsWindow, int? Pid = null)
    {
        public string Key { get; init; } = Exe;
    }

    /// <summary>
    /// Finds the apps that have an audio session, for per-app audio capture. Which process
    /// represents an app is decided by <see cref="AppAudioResolver"/>.
    /// </summary>
    internal static class AppAudioService
    {
        // Audio pids that need no further look, and how many polls the others have been seen in.
        private static readonly HashSet<int> _settledPids = [];
        private static readonly Dictionary<int, int> _attempts = [];
        // An app still without a window after this many polls (started in the tray) is only looked at
        // once per this many polls: the scans are too costly to repeat every second for days.
        private const int MaxAttempts = 30;
        // Kept open between polls. Opening them every second left 4 registry handles and about 45 KB
        // behind each time, until a garbage collection that can be half an hour away.
        private static volatile List<MMDevice>? _devices;

        /// <summary>Call when the playback devices changed, so the next poll opens the current ones.</summary>
        public static void InvalidateDevices() => _devices = null;

        public static void Reset()
        {
            _settledPids.Clear();
            _attempts.Clear();
        }

        /// <summary>
        /// Apps with an audio session that have no source yet, audible ones first.
        /// Cheap when nothing changed: the process and window scans only run for audio pids not seen before.
        /// Not thread-safe; the caller serialises calls.
        /// </summary>
        public static List<AudioApp> FindNewApps(IEnumerable<string> capturedExes, IEnumerable<(int Pid, string Exe)> capturedPids)
        {
            var result = new List<AudioApp>();
            try
            {
                var sessionPids = GetAudioSessionPids();
                // Forget pids whose session is gone, so a reused pid is looked at again.
                _settledPids.IntersectWith(sessionPids);
                foreach (int gone in _attempts.Keys.Except(sessionPids).ToList()) _attempts.Remove(gone);
                var audioPids = new List<int>();
                foreach (int pid in sessionPids.Where(pid => !_settledPids.Contains(pid)))
                {
                    int attempt = _attempts[pid] = _attempts.GetValueOrDefault(pid) + 1;
                    if (attempt <= MaxAttempts || attempt % MaxAttempts == 0) audioPids.Add(pid);
                }
                if (audioPids.Count == 0) return result;

                var procs = SnapshotProcesses();
                var windows = SnapshotWindows();
                var (capture, settled) = AppAudioResolver.Resolve(
                    audioPids, sessionPids.ToHashSet(), procs, windows.Keys.ToHashSet(), capturedExes, capturedPids, Environment.ProcessId);

                _settledPids.UnionWith(settled);
                foreach (int pid in audioPids.Where(p => !settled.Contains(p) && _attempts[p] == MaxAttempts))
                    Log.Information($"Per-app audio: {procs.GetValueOrDefault(pid).Exe ?? "pid " + pid} has no window and cannot be captured until it shows one");

                foreach (var (pid, namedBy) in capture)
                {
                    string exe = procs[namedBy].Exe;
                    var (title, cls) = windows[namedBy];
                    var app = new AudioApp(exe, GetDisplayName(namedBy, exe), ObsWindow(title, cls, exe));
                    result.Add(pid == namedBy ? app : app with { Exe = procs[pid].Exe, Pid = pid, Key = $"{exe}>{procs[pid].Exe}" });
                }
            }
            catch (Exception ex)
            {
                InvalidateDevices(); // one may have been unplugged since the last poll
                Log.Warning($"Per-app audio: failed to look for apps: {ex.Message}");
            }
            return result;
        }

        /// <summary>For each exe with a window OBS can find, the string OBS matches that window by.</summary>
        public static Dictionary<string, string> GetWindowsByExe()
        {
            var result = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (var (pid, (title, cls)) in SnapshotWindows(titledOnly: false).OrderByDescending(w => w.Value.Title.Length > 0))
            {
                if (GetExePath(pid) is not string path) continue;
                string exe = Path.GetFileName(path);
                result.TryAdd(exe, ObsWindow(title, cls, exe));
            }
            return result;
        }

        /// <summary>Whether the process still runs. OBS holding a handle keeps an exited process openable, so opening it proves nothing.</summary>
        public static bool IsRunning(int pid)
        {
            try
            {
                using var process = Process.GetProcessById(pid);
                return !process.HasExited;
            }
            catch (ArgumentException)
            {
                return false;
            }
            catch
            {
                return true; // not allowed to look: keep capturing
            }
        }

        private static string ObsWindow(string title, string cls, string exe) => $"{Encode(title)}:{Encode(cls)}:{Encode(exe)}";

        // OBS stores a window as "title:class:exe" and escapes these two characters inside each part.
        private static string Encode(string s) => s.Replace("#", "#22").Replace(":", "#3A");

        /// <summary>
        /// Pids with an audio session on any active output device, audible ones first. Many apps
        /// keep a silent stream open, so "audible" is the session's current peak level, not its state.
        /// </summary>
        private static List<int> GetAudioSessionPids()
        {
            var playing = new List<int>();
            var idle = new List<int>();
            foreach (var device in _devices ??= GetPlaybackDevices())
            {
                device.AudioSessionManager.RefreshSessions();
                var sessions = device.AudioSessionManager.Sessions;
                for (int i = 0; i < sessions.Count; i++)
                {
                    using var session = sessions[i];
                    if (session.IsSystemSoundsSession || session.State == AudioSessionState.AudioSessionStateExpired)
                        continue;
                    int pid = (int)session.GetProcessID;
                    if (pid == 0) continue;
                    bool audible = session.State == AudioSessionState.AudioSessionStateActive
                        && session.AudioMeterInformation.MasterPeakValue > 0.0001f;
                    (audible ? playing : idle).Add(pid);
                }
            }
            return playing.Concat(idle).Distinct().ToList();
        }

        private static List<MMDevice> GetPlaybackDevices()
        {
            using var enumerator = new MMDeviceEnumerator();
            return enumerator.EnumerateAudioEndPoints(DataFlow.Render, DeviceState.Active).ToList();
        }

        private static Dictionary<int, (int Parent, string Exe)> SnapshotProcesses()
        {
            var raw = new Dictionary<int, (int Parent, string Exe)>();
            IntPtr snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if (snapshot == INVALID_HANDLE_VALUE) return raw;
            try
            {
                var entry = new PROCESSENTRY32W { dwSize = (uint)Marshal.SizeOf<PROCESSENTRY32W>() };
                if (Process32FirstW(snapshot, ref entry))
                {
                    do raw[(int)entry.th32ProcessID] = ((int)entry.th32ParentProcessID, entry.szExeFile);
                    while (Process32NextW(snapshot, ref entry));
                }
            }
            finally
            {
                CloseHandle(snapshot);
            }

            // Windows keeps the parent pid after the parent exits, and pids get reused. A "parent"
            // that started after its child is an unrelated process; following it would attach the
            // app to the wrong family and its audio would not be recorded.
            var starts = new Dictionary<int, long>();
            long? StartOf(int pid)
            {
                if (starts.TryGetValue(pid, out long cached)) return cached == 0 ? null : cached;
                long value = 0;
                IntPtr h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
                if (h != IntPtr.Zero)
                {
                    if (GetProcessTimes(h, out long created, out _, out _, out _)) value = created;
                    CloseHandle(h);
                }
                starts[pid] = value;
                return value == 0 ? null : value;
            }

            var procs = new Dictionary<int, (int Parent, string Exe)>(raw.Count);
            foreach (var (pid, p) in raw)
            {
                bool parentIsReal = raw.ContainsKey(p.Parent)
                    && StartOf(pid) is long childStart
                    && StartOf(p.Parent) is long parentStart
                    && parentStart <= childStart;
                procs[pid] = (parentIsReal ? p.Parent : 0, p.Exe);
            }
            return procs;
        }

        /// <summary>
        /// For each process, the first top-level window OBS would accept (visible, not a tool window),
        /// a titled one if there is any. OBS itself does not need a title; naming an app does.
        /// </summary>
        private static Dictionary<int, (string Title, string Class)> SnapshotWindows(bool titledOnly = true)
        {
            var windows = new Dictionary<int, (string Title, string Class)>();
            var text = new StringBuilder(512);
            EnumWindows((hwnd, _) =>
            {
                if (!IsWindowVisible(hwnd)) return true;
                long exStyle = GetWindowLongPtrW(hwnd, GWL_EXSTYLE).ToInt64();
                long style = GetWindowLongPtrW(hwnd, GWL_STYLE).ToInt64();
                if ((exStyle & WS_EX_TOOLWINDOW) != 0 || (style & WS_CHILD) != 0) return true;

                GetWindowThreadProcessId(hwnd, out uint pid);
                bool known = windows.TryGetValue((int)pid, out var seen);
                if (pid == 0 || (known && seen.Title.Length > 0)) return true;

                text.Clear();
                GetWindowTextW(hwnd, text, text.Capacity);
                string title = text.ToString();
                if (title.Length == 0 && (titledOnly || known)) return true;

                text.Clear();
                GetClassNameW(hwnd, text, text.Capacity);
                windows[(int)pid] = (title, text.ToString());
                return true;
            }, IntPtr.Zero);
            return windows;
        }

        /// <summary>The app's product name ("Discord"), falling back to the exe name without extension.</summary>
        private static string GetDisplayName(int pid, string exe)
        {
            try
            {
                if (GetExePath(pid) is string path)
                {
                    var info = FileVersionInfo.GetVersionInfo(path);
                    string? name = string.IsNullOrWhiteSpace(info.ProductName) ? info.FileDescription : info.ProductName;
                    if (!string.IsNullOrWhiteSpace(name)) return name.Trim();
                }
            }
            catch
            {
                // Fall through to the exe name.
            }
            return Path.GetFileNameWithoutExtension(exe);
        }

        private static string? GetExePath(int pid)
        {
            IntPtr h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
            if (h == IntPtr.Zero) return null;
            try
            {
                var path = new StringBuilder(1024);
                int size = path.Capacity;
                return QueryFullProcessImageNameW(h, 0, path, ref size) ? path.ToString() : null;
            }
            finally
            {
                CloseHandle(h);
            }
        }

        #region Win32

        private const uint TH32CS_SNAPPROCESS = 0x2;
        private const int PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
        private const int GWL_STYLE = -16;
        private const int GWL_EXSTYLE = -20;
        private const long WS_CHILD = 0x40000000;
        private const long WS_EX_TOOLWINDOW = 0x80;
        private static readonly IntPtr INVALID_HANDLE_VALUE = new(-1);

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct PROCESSENTRY32W
        {
            public uint dwSize;
            public uint cntUsage;
            public uint th32ProcessID;
            public IntPtr th32DefaultHeapID;
            public uint th32ModuleID;
            public uint cntThreads;
            public uint th32ParentProcessID;
            public int pcPriClassBase;
            public uint dwFlags;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
            public string szExeFile;
        }

        private delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lParam);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
        private static extern bool Process32FirstW(IntPtr snapshot, ref PROCESSENTRY32W entry);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
        private static extern bool Process32NextW(IntPtr snapshot, ref PROCESSENTRY32W entry);

        [DllImport("kernel32.dll")]
        private static extern IntPtr OpenProcess(int access, bool inherit, int pid);

        [DllImport("kernel32.dll")]
        private static extern bool CloseHandle(IntPtr handle);

        [DllImport("kernel32.dll")]
        private static extern bool GetProcessTimes(IntPtr process, out long creation, out long exit, out long kernel, out long user);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
        private static extern bool QueryFullProcessImageNameW(IntPtr process, int flags, StringBuilder name, ref int size);

        [DllImport("user32.dll")]
        private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);

        [DllImport("user32.dll")]
        private static extern bool IsWindowVisible(IntPtr hwnd);

        [DllImport("user32.dll")]
        private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetWindowTextW(IntPtr hwnd, StringBuilder text, int max);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetClassNameW(IntPtr hwnd, StringBuilder text, int max);

        [DllImport("user32.dll")]
        private static extern IntPtr GetWindowLongPtrW(IntPtr hwnd, int index);

        #endregion
    }
}
