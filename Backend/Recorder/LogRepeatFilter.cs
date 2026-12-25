namespace ScreenLoop.Backend.Recorder
{
    /// <summary>
    /// Thins out a line OBS keeps repeating, such as a device it retries every few seconds for days.
    /// Lines of several sources interleave, so each line has its own count.
    /// Checked by scripts/check-app-audio.ps1.
    /// </summary>
    internal sealed class LogRepeatFilter
    {
        // Normal output repeats lines too (every audio encoder prints its settings), so start well above that.
        private const int Limit = 50;
        private const int EveryAfterLimit = 1000;
        private const int MaxLines = 500;
        private static readonly TimeSpan ForgetAfter = TimeSpan.FromMinutes(10);

        private readonly Dictionary<string, (int Count, DateTime Last)> _seen = [];

        /// <returns>The line to log, or null to drop it.</returns>
        public string? Filter(string line, DateTime now)
        {
            int count = _seen.TryGetValue(line, out var seen) && now - seen.Last < ForgetAfter ? seen.Count + 1 : 1;
            _seen[line] = (count, now);
            if (_seen.Count > MaxLines)
            {
                foreach (string old in _seen.Where(s => now - s.Value.Last >= ForgetAfter).Select(s => s.Key).ToList())
                    _seen.Remove(old);
                if (_seen.Count > MaxLines) _seen.Clear();
            }

            if (count < Limit) return line;
            if (count == Limit) return $"{line} (repeated {count} times, now logged once per {EveryAfterLimit})";
            return count % EveryAfterLimit == 0 ? $"{line} (repeated {count} times)" : null;
        }
    }
}
