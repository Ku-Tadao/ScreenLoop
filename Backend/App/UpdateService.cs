using ScreenLoop.Backend.Recorder;
using Serilog;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Velopack;
using Velopack.Sources;

namespace ScreenLoop.Backend.App
{
    public static class UpdateService
    {
        // The downloaded update that is ready to install. A failed later check leaves it alone.
        private static UpdateInfo? LatestUpdateInfo;
        public static GithubSource Source = new GithubSource("https://github.com/Ku-Tadao/ScreenLoop", null, false);
        public static GithubSource BetaSource = new GithubSource("https://github.com/Ku-Tadao/ScreenLoop", null, true);
        public static UpdateManager UpdateManager { get; private set; } = new UpdateManager(Source);

        private static readonly TimeSpan CheckInterval = TimeSpan.FromHours(1);
        private static System.Threading.Timer? _checkTimer;
        private static readonly SemaphoreSlim _checkLock = new(1, 1);

        /// <summary>Checks for updates now and then every hour while the app runs.</summary>
        public static void StartPeriodicChecks()
        {
            _checkTimer ??= new System.Threading.Timer(_ => _ = UpdateAppIfNecessary(), null, TimeSpan.Zero, CheckInterval);
        }

        /// <summary>
        /// Checks for an update and downloads it. With auto-install on, a downloaded update is
        /// installed right away unless ScreenLoop is busy; then the next hourly check tries again.
        /// </summary>
        public static async Task<bool> UpdateAppIfNecessary()
        {
            if (!await _checkLock.WaitAsync(0)) return false; // a check is already running
            string? downloadingVersion = null;
            try
            {
                bool useBetaChannel = Core.Models.Settings.Instance.ReceiveBetaUpdates;
                if (useBetaChannel)
                {
                    UpdateManager = new UpdateManager(BetaSource);
                    Log.Information("Using beta update channel");
                }
                else
                {
                    UpdateManager = new UpdateManager(Source);
                    Log.Information("Using stable update channel");
                }

                if (!UpdateManager.IsInstalled)
                {
                    Log.Information("Skipping update check: app is not installed (running from dev/portable build)");
                    return false;
                }

                Log.Information("Checking if update is necessary");
                UpdateInfo? newVersion;
                Core.Models.AppState.Instance.IsCheckingForUpdates = true;
                try
                {
                    newVersion = await UpdateManager.CheckForUpdatesAsync();
                }
                finally
                {
                    Core.Models.AppState.Instance.IsCheckingForUpdates = false;
                }

                if (newVersion == null)
                {
                    Log.Information("No update available");
                    LatestUpdateInfo = null;
                    return false;
                }

                string targetVersion = newVersion.TargetFullRelease.Version.ToString();

                // Already downloaded by an earlier check: don't download or announce it again.
                if (targetVersion == LatestUpdateInfo?.TargetFullRelease.Version.ToString())
                {
                    TryAutoInstall();
                    return true;
                }

                // Fetch latest release notes immediately so the UI has fresh data while showing the update
                _releaseNotes = null;
                _ = Task.Run(GetReleaseNotes);

                downloadingVersion = targetVersion;
                await SendUpdateProgressToFrontend(targetVersion, 0, "downloading", $"Starting download of update to version {targetVersion}...");

                // Download and apply the update with progress reporting
                Log.Information($"Installing update to version {targetVersion}");
                await UpdateManager.DownloadUpdatesAsync(
                    newVersion,
                    progress => { _ = SendDownloadProgress(targetVersion, progress); }
                );

                LatestUpdateInfo = newVersion;
                await AnnounceReadyUpdate();
                TryAutoInstall();
                return true;
            }
            catch (Exception ex)
            {
                Log.Error(ex, "Error during update check/installation");
                if (downloadingVersion != null)
                    await SendUpdateProgressToFrontend(downloadingVersion, 0, "error", "The update could not be downloaded. ScreenLoop tries again within an hour.");
                return false;
            }
            finally
            {
                _checkLock.Release();
            }
        }

        /// <summary>
        /// Tells the UI about a downloaded update. Also sent on every new connection: an update that
        /// finished while the window did not exist yet (start with Windows) would stay unnoticed.
        /// </summary>
        public static async Task AnnounceReadyUpdate()
        {
            if (LatestUpdateInfo?.TargetFullRelease.Version.ToString() is not { } version) return;
            await SendUpdateProgressToFrontend(version, 100, "ready", $"Update to version {version} is ready to install");
        }

        private static bool IsRecordingSession =>
            Core.Models.AppState.Instance.Recording != null
            && Core.Models.Settings.Instance.RecordingMode != Core.Models.RecordingMode.Buffer;

        private static void TryAutoInstall()
        {
            if (!Core.Models.Settings.Instance.AutoInstallUpdates) return;

            // A session recording, replay save, export or import would be cut off by the restart. The replay
            // buffer is not waited for: it always runs, and its unsaved footage is lost on any restart.
            if (IsRecordingSession || OBSService.IsBusy || Media.ClipService.IsBusy || Media.CompressionService.IsBusy || Media.ImportService.IsBusy)
            {
                Log.Information("Auto-install: ScreenLoop is busy; trying again at the next update check");
                return;
            }

            Log.Information("Auto-install: installing the downloaded update");
            // Comes back in the tray, like a start with Windows, instead of popping up mid-game.
            ApplyUpdate(["--from-startup"]);
        }

        public static void ApplyUpdate() => ApplyUpdate([]);

        private static void ApplyUpdate(string[] extraArgs)
        {
            Log.Information("Applying update");
            if (LatestUpdateInfo == null)
            {
                Log.Warning("No update info available, cannot apply update");
                return;
            }

            var targetRelease = LatestUpdateInfo.TargetFullRelease;

            // A replay that is being saved gets the time to finish.
            SpinWait.SpinUntil(() => !OBSService.IsBusy, TimeSpan.FromSeconds(30));

            try
            {
                // Do not let OBS teardown block the updater. The updater exits this process once it
                // starts, so a short cleanup attempt is enough before handing control to Velopack.
                // A session recording gets the time OBS needs to finish writing its file.
                var timeout = TimeSpan.FromSeconds(IsRecordingSession ? 30 : 3);
                var shutdownTask = Task.Run(OBSService.Shutdown);
                if (!shutdownTask.Wait(timeout))
                {
                    Log.Warning("OBS shutdown did not finish within {Seconds} seconds; applying update anyway.", timeout.TotalSeconds);
                }
            }
            catch (Exception ex)
            {
                Log.Error(ex, "OBS shutdown failed before applying update; applying update anyway.");
            }

            Log.Information($"Restarting into update version {targetRelease.Version}");
            // Both describe how this run was started, not how the updated app should start.
            var args = Environment.GetCommandLineArgs().Skip(1)
                .Where(a => a != "--from-startup" && !a.StartsWith(ElevationService.RelaunchArg))
                .Concat(extraArgs);
            try
            {
                UpdateManager.ApplyUpdatesAndRestart(targetRelease, args.ToArray());
            }
            catch (Exception ex)
            {
                Log.Error(ex, "Could not start the updater");
                _ = MessageService.ShowModal("Update failed", "The update could not be installed. Restart ScreenLoop to continue recording and try again.", "error");
            }
        }

        private static Task SendDownloadProgress(string version, int progress) => progress < 100
            ? SendUpdateProgressToFrontend(version, progress, "downloading", $"Downloading update: {progress}% complete")
            : SendUpdateProgressToFrontend(version, progress, "downloaded", "Download complete, preparing to install");

        private static Task SendUpdateProgressToFrontend(string version, int progress, string status, string message) =>
            MessageService.SendFrontendMessage("UpdateProgress", new { version, progress, status, message });

        public static async Task<bool> ForceReinstallCurrentVersionAsync(CancellationToken ct = default)
        {
            try
            {
                Core.Models.AppState.Instance.IsCheckingForUpdates = true;

                bool useBetaChannel = Core.Models.Settings.Instance.ReceiveBetaUpdates;
                UpdateManager = new UpdateManager(useBetaChannel ? BetaSource : Source);
                var current = UpdateManager.CurrentVersion;

                if (current == null)
                {
                    Log.Warning("Force reinstall aborted: not an installed build (no CurrentVersion).");
                    return false;
                }

                string? appId = UpdateManager.AppId;
                string channel = VelopackRuntimeInfo.SystemOs.GetOsShortName();

                var updateSource = useBetaChannel ? BetaSource : Source;

#pragma warning disable CS8625 // Cannot convert null literal to non-nullable reference type
                var feed = await updateSource.GetReleaseFeed(
                    logger: null,
                    appId: appId,
                    channel: channel,
                    stagingId: null);
#pragma warning restore CS8625

                var target = feed.Assets
                    .Where(a => a.PackageId == appId)
                    .Where(a => a.Version == current)
                    .OrderByDescending(a => a.Type)
                    .FirstOrDefault();

                if (target == null)
                {
                    Log.Error($"Force reinstall failed: version {current} not found in feed '{channel}'.");
                    return false;
                }

                string targetVersion = target.Version.ToString();

                var updateInfo = new UpdateInfo(target, isDowngrade: false);

                await UpdateManager.DownloadUpdatesAsync(
                    updateInfo,
                    progress => { _ = SendDownloadProgress(targetVersion, progress); },
                    ct);


                Log.Information($"Applying force reinstall of {targetVersion}");
                UpdateManager.ApplyUpdatesAndRestart(updateInfo.TargetFullRelease);
                return true;
            }
            catch (Exception ex)
            {
                Log.Error(ex, "Force reinstall failed");
                return false;
            }
            finally
            {
                Core.Models.AppState.Instance.IsCheckingForUpdates = false;
            }
        }

        // Kept for an hour so reconnects of the UI don't each cost a GitHub API request.
        private sealed record CachedReleaseNotes(bool Beta, DateTime FetchedUtc, List<object> Notes);
        private static CachedReleaseNotes? _releaseNotes;

        public static async Task GetReleaseNotes()
        {
            try
            {
                // Check if beta releases should be included
                bool includeBeta = Core.Models.Settings.Instance.ReceiveBetaUpdates;

                if (_releaseNotes is { } cached && cached.Beta == includeBeta && DateTime.UtcNow - cached.FetchedUtc < CheckInterval)
                {
                    await MessageService.SendFrontendMessage("ReleaseNotes", new { releaseNotesList = cached.Notes });
                    return;
                }

                Log.Information("Getting release notes from GitHub API");

                // Get current version
                NuGet.Versioning.SemanticVersion currentVersion;
                if (UpdateManager.CurrentVersion != null)
                {
                    currentVersion = NuGet.Versioning.SemanticVersion.Parse(UpdateManager.CurrentVersion.ToString());
                }
                else
                {
                    // Not an installed build (local development): fall back to a placeholder
                    // so the release-notes list still renders.
                    currentVersion = NuGet.Versioning.SemanticVersion.Parse("0.6.6");
                }

                Log.Information($"Current version: {currentVersion}");

                // Create HttpClient for GitHub API
                using var httpClient = new HttpClient();
                httpClient.DefaultRequestHeaders.Accept.Add(new MediaTypeWithQualityHeaderValue("application/vnd.github.v3+json"));
                httpClient.DefaultRequestHeaders.UserAgent.Add(new ProductInfoHeaderValue("ScreenLoop", currentVersion.ToString()));

                // Fetch releases from GitHub API
                var response = await httpClient.GetAsync($"https://api.github.com/repos/Ku-Tadao/ScreenLoop/releases");
                response.EnsureSuccessStatusCode();

                var content = await response.Content.ReadAsStringAsync();
                var releases = JsonSerializer.Deserialize<List<GitHubRelease>>(content, new JsonSerializerOptions
                {
                    PropertyNameCaseInsensitive = true
                });

                if (releases == null || !releases.Any())
                {
                    Log.Information("No releases found on GitHub");
                    return;
                }

                // Filter and process releases
                var releaseNotesList = new List<object>();

                foreach (var release in releases)
                {
                    if (!includeBeta && release.Prerelease)
                    {
                        continue;
                    }

                    // Try to parse the tag name as a version
                    string versionString = release.TagName;
                    if (versionString.StartsWith("v") || versionString.StartsWith("V"))
                    {
                        versionString = versionString.Substring(1);
                    }

                    // Handle prerelease versions (release candidate and beta)
                    if (versionString.Contains("-rc.") || versionString.Contains("-beta."))
                    {
                        // Extract base version without prerelease suffix for comparison
                        string baseVersionStr = versionString.Split('-')[0];
                        if (!NuGet.Versioning.SemanticVersion.TryParse(baseVersionStr, out _))
                        {
                            Log.Warning($"Could not parse version from tag: {release.TagName}");
                            continue;
                        }
                    }
                    else if (!NuGet.Versioning.SemanticVersion.TryParse(versionString, out _))
                    {
                        Log.Warning($"Could not parse version from tag: {release.TagName}");
                        continue;
                    }

                    // Include release notes
                    string releaseNotes = !string.IsNullOrEmpty(release.Body)
                        ? release.Body
                        : $"No release notes available for version {versionString}";

                    string base64Markdown = Convert.ToBase64String(Encoding.UTF8.GetBytes(releaseNotes));

                    releaseNotesList.Add(new
                    {
                        version = versionString,
                        base64Markdown,
                        releaseDate = release.PublishedAt
                    });

                    // Limit to 20 releases (80 if beta is enabled)
                    if (releaseNotesList.Count >= (includeBeta ? 80 : 20))
                    {
                        break;
                    }
                }

                _releaseNotes = new(includeBeta, DateTime.UtcNow, releaseNotesList);
                await MessageService.SendFrontendMessage("ReleaseNotes", new { releaseNotesList });

                Log.Information($"Sent {releaseNotesList.Count} release notes to frontend");
            }
            catch (Exception ex)
            {
                Log.Error(ex, "Error getting release notes from GitHub API");
            }
        }

        /// <summary>Where the outgoing version leaves its number while an update is applied.</summary>
        public static readonly string PreviousVersionPath = Path.Combine(Path.GetTempPath(), "screenloop.tmp");

        /// <summary>After an update, opens the notes of everything newer than the version that was replaced.</summary>
        public static async Task ShowReleaseNotesAfterUpdate()
        {
            try
            {
                if (UpdateManager.CurrentVersion == null || !File.Exists(PreviousVersionPath)) return;

                string previousVersion = File.ReadAllText(PreviousVersionPath);
                File.Delete(PreviousVersionPath);
                if (previousVersion == UpdateManager.CurrentVersion.ToString()) return; // the update did not go through

                Log.Information($"Updated from version {previousVersion} to {UpdateManager.CurrentVersion}");
                await MessageService.SendFrontendMessage("ShowReleaseNotes", previousVersion);
            }
            catch (Exception ex)
            {
                Log.Warning(ex, "Could not show the release notes after the update");
            }
        }

        // The parts of the GitHub API response that are used.
        private class GitHubRelease
        {
            [JsonPropertyName("tag_name")]
            public required string TagName { get; set; }

            public bool Prerelease { get; set; }
            public string? Body { get; set; }

            [JsonPropertyName("published_at")]
            public DateTime? PublishedAt { get; set; }
        }
    }
}
