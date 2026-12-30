namespace ScreenLoop.Backend.Windows.Audio
{
    /// <summary>
    /// Decides which processes get a per-app audio source. Pure logic, checked by scripts/check-app-audio.ps1.
    ///
    /// Capturing a process records it and its direct children, but not grandchildren (measured with
    /// OBS 33 on Windows 11). So an app's sound is credited to its own process or that process's parent,
    /// never higher: Chrome opened from a link in Discord plays from a grandchild of Discord, and
    /// crediting it to Discord lost it entirely. Two sources must also never overlap, or a sound would
    /// be recorded twice.
    ///
    /// Some apps play from a process with no window whose parent has no window either: a WebView2
    /// app (app -> WebView2 browser -> audio process). Those are captured by pid instead, at the
    /// audio process's parent, and named after the nearest window above.
    /// </summary>
    internal static class AppAudioResolver
    {
        // Everything on the desktop descends from these, so capturing one would capture (and double) every app.
        private static readonly HashSet<string> Shells = new(StringComparer.OrdinalIgnoreCase)
        {
            "explorer.exe", "svchost.exe", "services.exe", "sihost.exe",
        };

        /// <param name="audioPids">Processes with an audio session to decide on, most important first.</param>
        /// <param name="sessionPids">Every process with an audio session, decided or not.</param>
        /// <param name="procs">Every running process: pid to (parent pid, exe name). Parent is 0 when unknown.</param>
        /// <param name="windowed">Processes that own a window OBS can target.</param>
        /// <param name="capturedExes">Exe names that already have a source.</param>
        /// <param name="capturedPids">Processes that already have a source by pid, with their exe name (a reused pid has another).</param>
        /// <param name="ownPid">This process; its own audio (clip playback) is never recorded.</param>
        /// <returns>
        /// Processes to create a source for, in order, each with the process whose window names it
        /// (itself when captured by window, an ancestor when captured by pid), plus the audio pids that are now settled
        /// (captured, covered by a captured ancestor, or ours) and need no further look.
        /// </returns>
        public static (List<(int Pid, int NamedBy)> Capture, HashSet<int> Settled) Resolve(
            IEnumerable<int> audioPids,
            IReadOnlySet<int> sessionPids,
            IReadOnlyDictionary<int, (int Parent, string Exe)> procs,
            IReadOnlySet<int> windowed,
            IEnumerable<string> capturedExes,
            IEnumerable<(int Pid, string Exe)> capturedPids,
            int ownPid)
        {
            var capturedNames = new HashSet<string>(capturedExes, StringComparer.OrdinalIgnoreCase);
            var captured = procs.Where(p => capturedNames.Contains(p.Value.Exe)).Select(p => p.Key).ToHashSet();
            foreach (var (pid, exe) in capturedPids)
                if (procs.TryGetValue(pid, out var p) && string.Equals(p.Exe, exe, StringComparison.OrdinalIgnoreCase))
                    captured.Add(pid);
            // Parents of captured processes that play sound: a source there would record that sound again.
            var aboveCaptured = new HashSet<int>();
            void MarkCaptured(int pid)
            {
                captured.Add(pid);
                if (sessionPids.Contains(pid) && Recorded(pid, procs).Skip(1).FirstOrDefault() is int parent and not 0)
                    aboveCaptured.Add(parent);
            }
            foreach (int c in captured.ToList()) MarkCaptured(c);

            var capture = new List<(int, int)>();
            var settled = new HashSet<int>();
            foreach (int pid in audioPids)
            {
                int? best = null;
                bool covered = false, blocked = false;
                bool ours = Chain(pid, procs).Contains(ownPid);
                foreach (int n in ours ? [] : Recorded(pid, procs))
                {
                    if (captured.Contains(n)) { covered = true; break; }
                    if (aboveCaptured.Contains(n)) { blocked = true; break; } // going higher would swallow an app that is already captured
                    if (windowed.Contains(n)) best = n;   // keep climbing: the topmost app with a window wins
                }

                if (covered || ours) { settled.Add(pid); continue; }
                if (best is not int root)
                {
                    // No window on the process or its parent: capture the parent by pid, if a window above names it.
                    if (blocked || Chain(pid, procs).Skip(2).FirstOrDefault(windowed.Contains) is not (int app and not 0))
                        continue; // no window yet; the caller retries
                    int host = Recorded(pid, procs).Last(); // the parent: a window two levels up means there is one
                    capture.Add((host, app));
                    settled.Add(pid);
                    MarkCaptured(host);
                    continue;
                }

                capture.Add((root, root));
                settled.Add(pid);
                // One source per exe: OBS matches a source to a window by exe name, so a second
                // instance of the same app cannot get a source of its own.
                string exe = procs[root].Exe;
                foreach (var p in procs.Where(p => string.Equals(p.Value.Exe, exe, StringComparison.OrdinalIgnoreCase)))
                    MarkCaptured(p.Key);
            }
            return (capture, settled);
        }

        /// <summary>
        /// Whether an app's source should exist right now. OBS retries a lost target every 3 seconds
        /// forever, so a source without one is removed until the app is back.
        /// </summary>
        /// <param name="running">The source exists.</param>
        /// <param name="pidAlive">For a source captured by pid: whether that process runs. Null when captured by window.</param>
        /// <param name="hooked">OBS is capturing a window's process. Stays true while the app is hidden in the tray.</param>
        /// <param name="hasWindow">The app has a window OBS can find.</param>
        public static bool ShouldCapture(bool running, bool? pidAlive, bool hooked, bool hasWindow) =>
            pidAlive is bool alive
                ? running && alive // never resumes by pid alone: Windows reuses pids. Resolve finds the new process.
                : hooked || hasWindow;

        /// <summary>The name itself, or when taken the first free of "name #2", "name #3", ...</summary>
        public static string FirstFree(string name, Func<string, bool> taken)
        {
            string free = name;
            for (int n = 2; taken(free); n++) free = $"{name} #{n}";
            return free;
        }

        // The processes whose source would record this process's sound: itself and its parent.
        private static IEnumerable<int> Recorded(int pid, IReadOnlyDictionary<int, (int Parent, string Exe)> procs) =>
            Chain(pid, procs).Take(2);

        // The process, then its parent, grandparent, ... stopping below any shell.
        private static IEnumerable<int> Chain(int pid, IReadOnlyDictionary<int, (int Parent, string Exe)> procs)
        {
            var visited = new HashSet<int>();
            while (pid != 0 && visited.Add(pid) && procs.TryGetValue(pid, out var p) && !Shells.Contains(p.Exe))
            {
                yield return pid;
                pid = p.Parent;
            }
        }
    }
}
