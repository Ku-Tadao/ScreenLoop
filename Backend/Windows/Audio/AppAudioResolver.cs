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
        /// <param name="ownPid">This process; its own audio (clip playback) is never recorded.</param>
        /// <returns>
        /// Processes to create a source for, in order, plus the audio pids that are now settled
        /// (captured, covered by a captured ancestor, or ours) and need no further look.
        /// </returns>
        public static (List<int> Capture, HashSet<int> Settled) Resolve(
            IEnumerable<int> audioPids,
            IReadOnlySet<int> sessionPids,
            IReadOnlyDictionary<int, (int Parent, string Exe)> procs,
            IReadOnlySet<int> windowed,
            IEnumerable<string> capturedExes,
            int ownPid)
        {
            var capturedNames = new HashSet<string>(capturedExes, StringComparer.OrdinalIgnoreCase);
            var captured = procs.Where(p => capturedNames.Contains(p.Value.Exe)).Select(p => p.Key).ToHashSet();
            // Parents of captured processes that play sound: a source there would record that sound again.
            var aboveCaptured = new HashSet<int>();
            void MarkCaptured(int pid)
            {
                captured.Add(pid);
                if (sessionPids.Contains(pid) && Recorded(pid, procs).Skip(1).FirstOrDefault() is int parent and not 0)
                    aboveCaptured.Add(parent);
            }
            foreach (int c in captured.ToList()) MarkCaptured(c);

            var capture = new List<int>();
            var settled = new HashSet<int>();
            foreach (int pid in audioPids)
            {
                int? best = null;
                bool covered = false;
                bool ours = Chain(pid, procs).Contains(ownPid);
                foreach (int n in ours ? [] : Recorded(pid, procs))
                {
                    if (captured.Contains(n)) { covered = true; break; }
                    if (aboveCaptured.Contains(n)) break; // going higher would swallow an app that is already captured
                    if (windowed.Contains(n)) best = n;   // keep climbing: the topmost app with a window wins
                }

                if (covered || ours) { settled.Add(pid); continue; }
                if (best is not int root) continue; // no window yet; the caller retries

                capture.Add(root);
                settled.Add(pid);
                // One source per exe: OBS matches a source to a window by exe name, so a second
                // instance of the same app cannot get a source of its own.
                string exe = procs[root].Exe;
                foreach (var p in procs.Where(p => string.Equals(p.Value.Exe, exe, StringComparison.OrdinalIgnoreCase)))
                    MarkCaptured(p.Key);
            }
            return (capture, settled);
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
