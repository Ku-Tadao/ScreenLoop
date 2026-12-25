namespace ScreenLoop.Backend.Shared
{
    public static class PathUtils
    {
        // Paths cross JSON boundaries (metadata, settings, WebSocket) and end up in logs,
        // so they're standardized on forward slashes. The few consumers that require
        // backslashes (e.g. explorer.exe /select) convert at the call site.
        public static string Normalize(string path)
        {
            return string.IsNullOrEmpty(path) ? path : path.Replace('\\', '/');
        }

        public static string? NormalizeOrNull(string? path)
        {
            return string.IsNullOrEmpty(path) ? path : path.Replace('\\', '/');
        }

        public static string Combine(string path1, string path2)
        {
            return Normalize(Path.Combine(path1, path2));
        }

        public static string Combine(string path1, string path2, string path3)
        {
            return Normalize(Path.Combine(path1, path2, path3));
        }

        public static string Combine(string path1, string path2, string path3, string path4)
        {
            return Normalize(Path.Combine(path1, path2, path3, path4));
        }

        /// <summary>
        /// Replaces a file so that a crash or power loss leaves either the old or the new content.
        /// The flush matters: without it the rename can reach the disk before the data does.
        /// </summary>
        public static void WriteAllTextAtomic(string path, string text)
        {
            string tempPath = path + ".tmp";
            using (var stream = new FileStream(tempPath, FileMode.Create, FileAccess.Write, FileShare.None))
            {
                stream.Write(System.Text.Encoding.UTF8.GetBytes(text));
                stream.Flush(flushToDisk: true);
            }
            File.Move(tempPath, path, overwrite: true);
        }
    }
}
