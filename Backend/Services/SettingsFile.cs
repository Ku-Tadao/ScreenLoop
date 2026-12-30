using ScreenLoop.Backend.Shared;
using Serilog;
using System.Text.Json;

namespace ScreenLoop.Backend.Services
{
    /// <summary>Reads the settings file so that damage to it never resets the settings silently.</summary>
    internal static class SettingsFile
    {
        /// <summary>
        /// The text of the settings file, or of the copy kept at the last start when the file is damaged.
        /// Null when neither is usable.
        /// </summary>
        public static string? Read(string path, out string? problem)
        {
            problem = null;
            string backupPath = path + ".bak";
            try
            {
                string json = ReadValidJson(path);
                try { PathUtils.WriteAllTextAtomic(backupPath, json); }
                catch (Exception ex) { Log.Warning(ex, "Could not back up the settings"); }
                return json;
            }
            catch (Exception ex)
            {
                Log.Error(ex, "Failed to read settings. The unreadable file is kept as settings.json.corrupt");
                // The file is saved over next, which would destroy the user's settings.
                try { File.Copy(path, path + ".corrupt", overwrite: true); }
                catch (Exception copyEx) { Log.Error(copyEx, "Could not keep a copy of the unreadable settings"); }
            }

            try
            {
                string json = ReadValidJson(backupPath);
                Log.Warning("Settings restored from {Path}", backupPath);
                problem = "Your settings file was damaged, so ScreenLoop restored the settings from its last good start. Changes made after that are lost.";
                return json;
            }
            catch (Exception ex)
            {
                Log.Error(ex, "No usable settings backup; starting with defaults");
                problem = "Your settings file was damaged and ScreenLoop had to start with the default settings. Check the recording folder first. The damaged file is kept as settings.json.corrupt.";
                return null;
            }
        }

        private static string ReadValidJson(string path)
        {
            for (int attempt = 1; ; attempt++)
            {
                try
                {
                    string json = File.ReadAllText(path);
                    using var document = JsonDocument.Parse(json);
                    if (document.RootElement.ValueKind != JsonValueKind.Object) throw new JsonException("Not a settings object");
                    return json;
                }
                // A virus scanner or sync tool can hold the file for a moment.
                catch (IOException ex) when (attempt < 10 && ex is not FileNotFoundException)
                {
                    Thread.Sleep(100);
                }
            }
        }
    }
}
