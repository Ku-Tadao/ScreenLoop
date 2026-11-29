using System.Net.WebSockets;
using System.Net;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Serilog;
using System.Diagnostics;
using ScreenLoop.Backend.Services;
using ScreenLoop.Backend.Core.Models;
using ScreenLoop.Backend.Media;
using ScreenLoop.Backend.Utils;
using ScreenLoop.Backend.Recorder;

namespace ScreenLoop.Backend.App
{
    public class Segment
    {
        public long Id { get; set; }
        // TODO (os): make this of type ContentType
        public required string Type { get; set; }
        public double StartTime { get; set; }
        public double EndTime { get; set; }
        public required string FileName { get; set; }
        public string? FilePath { get; set; }
        public required string Game { get; set; }
        public string Title { get; set; } = string.Empty;
        public int? IgdbId { get; set; }
        public List<int>? MutedAudioTracks { get; set; }
        public Dictionary<int, double>? AudioTrackVolumes { get; set; }
    }

    public static class MessageService
    {
        private static WebSocket? activeWebSocket;
        private static readonly SemaphoreSlim sendLock = new SemaphoreSlim(1, 1);
        private static string? trustedOrigin;
        private static int stateSendRunning;
        private static int stateSendPending;
        private static int orphanScanStarted;
        private static int audioLevelSendRunning;
        private static readonly JsonSerializerOptions jsonOptions = new JsonSerializerOptions
        {
            PropertyNamingPolicy = JsonNamingPolicy.CamelCase
        };

        public static void ConfigureTrustedOrigin(string appUrl)
        {
            if (!Uri.TryCreate(appUrl, UriKind.Absolute, out var uri))
                throw new ArgumentException("The app URL must be absolute.", nameof(appUrl));

            trustedOrigin = uri.GetLeftPart(UriPartial.Authority);
        }

        public static async Task HandleMessage(string message)
        {
            Log.Information("Websocket message received: " + GeneralUtils.RedactSensitiveInfo(message));
            if (string.IsNullOrEmpty(message))
            {
                Log.Information("Received empty message.");
                return;
            }

            // Handle heartbeat ping (plain string, not JSON)
            if (message == "ping")
            {
                await SendFrontendMessage("pong", new { });
                return;
            }

            try
            {
                using var jsonDoc = JsonDocument.Parse(message);
                var root = jsonDoc.RootElement;

                // A JsonElement borrows the JsonDocument's pooled buffer, which is returned
                // when this method exits. Anything handed to a fire-and-forget task therefore
                // needs a detached copy, or it reads a recycled buffer once the task resumes.
                JsonElement CloneParameters() =>
                    root.TryGetProperty("Parameters", out var parameters) ? parameters.Clone() : default;

                if (root.TryGetProperty("Method", out JsonElement methodElement))
                {
                    string? method = methodElement.GetString();

                    if (method == null)
                    {
                        Log.Warning("Received message with null method.");
                        return;
                    }

                    switch (method)
                    {
                        case "ToggleFullscreen":
                            if (root.TryGetProperty("Parameters", out var fsParams) &&
                                fsParams.TryGetProperty("enabled", out var enabledEl))
                            {
                                bool enabled = enabledEl.GetBoolean();
                                try
                                {
                                    Program.SetFullscreen(enabled);
                                }
                                catch (Exception ex)
                                {
                                    Log.Error(ex, "Failed to toggle fullscreen");
                                }
                            }
                            break;
                        case "Login":
                        case "Logout":
                            Log.Information("{Method} ignored because ScreenLoop is local-only.", method);
                            break;
                        case "CancelClip":
                            if (root.TryGetProperty("Parameters", out var cancelClipParams) &&
                                cancelClipParams.TryGetProperty("id", out var clipId))
                            {
                                await ClipService.CancelClip(clipId.GetInt32());
                            }
                            break;
                        case "CreateClip":
                            var clipParameters = CloneParameters();
                            _ = Task.Run(() => HandleCreateClip(clipParameters));
                            break;
                        case "CreateAiClip":
                            Log.Information("CreateAiClip ignored because cloud highlight generation has been removed.");
                            break;
                        case "CompressVideo":
                            var compressParameters = CloneParameters();
                            _ = Task.Run(() => HandleCompressVideo(compressParameters));
                            break;
                        case "ApplyUpdate":
                            UpdateService.ApplyUpdate();
                            break;
                        case "CheckForUpdates":
                            Log.Information("CheckForUpdates command received.");
                            _ = Task.Run(UpdateService.UpdateAppIfNecessary);
                            break;
                        case "AddToWhitelist":
                        case "RemoveFromWhitelist":
                        case "AddToBlacklist":
                        case "RemoveFromBlacklist":
                        case "MoveGame":
                            Log.Information("{Method} ignored because game detection has been removed.", method);
                            break;
                        case "DeleteContent":
                            var deleteContentParameters = CloneParameters();
                            _ = Task.Run(() => HandleDeleteContent(deleteContentParameters));
                            break;
                        case "DeleteMultipleContent":
                            var deleteMultipleContentParameters = CloneParameters();
                            _ = Task.Run(() => HandleDeleteMultipleContent(deleteMultipleContentParameters));
                            break;
                        case "ToggleFavorite":
                            var favoriteParameters = CloneParameters();
                            _ = Task.Run(() => ContentService.ToggleFavorite(favoriteParameters));
                            break;
                        case "UploadContent":
                            Log.Information("UploadContent ignored because ScreenLoop is local-only.");
                            break;
                        case "CancelUpload":
                            Log.Information("CancelUpload ignored because ScreenLoop is local-only.");
                            break;
                        case "OpenFileLocation":
                            root.TryGetProperty("Parameters", out JsonElement openFileLocationParameterElement);
                            openFileLocationParameterElement.TryGetProperty("FilePath", out JsonElement filePathElement);
                            Process.Start("explorer.exe", $"/select,\"{filePathElement.ToString().Replace("/", "\\")}\"");
                            break;
                        case "CopyFileToClipboard":
                            root.TryGetProperty("Parameters", out JsonElement copyFileParams);
                            if (copyFileParams.TryGetProperty("FilePath", out JsonElement copyFilePath))
                            {
                                string clipboardFilePath = copyFilePath.GetString()!;
                                if (File.Exists(clipboardFilePath))
                                {
                                    var thread = new Thread(() =>
                                    {
                                        try
                                        {
                                            var files = new System.Collections.Specialized.StringCollection();
                                            files.Add(clipboardFilePath);
                                            System.Windows.Forms.Clipboard.SetFileDropList(files);
                                        }
                                        catch (Exception ex)
                                        {
                                            // Another process can hold the clipboard open; an escaping
                                            // exception on this thread would take the app down with it.
                                            Log.Warning(ex, "Failed to copy {FilePath} to the clipboard", clipboardFilePath);
                                        }
                                    })
                                    {
                                        IsBackground = true
                                    };
                                    thread.SetApartmentState(ApartmentState.STA);
                                    thread.Start();
                                }
                                else
                                {
                                    Log.Warning($"File not found for clipboard copy: {clipboardFilePath}");
                                }
                            }
                            break;
                        case "OpenInBrowser":
                            root.TryGetProperty("Parameters", out JsonElement openInBrowserParameterElement);
                            if (openInBrowserParameterElement.TryGetProperty("Url", out JsonElement urlElement))
                            {
                                string? url = urlElement.GetString();
                                if (Uri.TryCreate(url, UriKind.Absolute, out Uri? uri) &&
                                    (uri.Scheme == Uri.UriSchemeHttp || uri.Scheme == Uri.UriSchemeHttps))
                                {
                                    Log.Information($"Opening URL in browser: {uri}");
                                    Process.Start(new ProcessStartInfo
                                    {
                                        FileName = uri.AbsoluteUri,
                                        UseShellExecute = true
                                    });
                                }
                                else
                                {
                                    Log.Warning($"Rejected invalid browser URL: {url}");
                                }
                            }
                            else
                            {
                                Log.Error("URL parameter not found in OpenInBrowser message");
                            }
                            break;
                        case "OpenLogsLocation":
                            _ = Task.Run(() => DiagnosticsService.LogSnapshot());
                            string logDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "ScreenLoop");
                            string? logFilePath = Directory.GetFiles(logDir, "*.log").FirstOrDefault();
                            if (!string.IsNullOrEmpty(logFilePath))
                            {
                                Process.Start("explorer.exe", $"/select,\"{logFilePath}\"");
                            }
                            else
                            {
                                Log.Warning("No log files found in the ScreenLoop directory");
                            }
                            break;
                        case "SelectGameExecutable":
                            Log.Information("SelectGameExecutable ignored because game detection has been removed.");
                            break;
                        case "StartRecording":
                            if (AppState.Instance.Recording != null || AppState.Instance.PreRecording != null)
                            {
                                Log.Information("Recording already in progress. Skipping...");
                                return;
                            }

                            _ = Task.Run(() => OBSService.StartRecording());
                            break;
                        case "StopRecording":
                            _ = Task.Run(OBSService.StopRecording);
                            break;
                        case "SaveReplayBuffer":
                            // The Save Replay button in the UI sends this; without a handler it
                            // fell through to "Unknown method" and did nothing.
                            if (AppState.Instance.Recording == null)
                            {
                                Log.Information("SaveReplayBuffer ignored because no recording is active.");
                                break;
                            }

                            _ = Task.Run(OBSService.SaveReplayBuffer);
                            break;
                        case "NewConnection":
                            Log.Information("NewConnection command received.");
                            await SendSettingsToFrontend("New connection");
                            await SendStateToFrontend("New connection");

                            // Get current version
                            if (UpdateService.UpdateManager.CurrentVersion != null)
                            {
                                string appVersion = UpdateService.UpdateManager.CurrentVersion.ToString();

                                // Send version to frontend to prevent mismatch
                                await SendFrontendMessage("AppVersion", new
                                {
                                    version = appVersion
                                });
                            }

                            _ = Task.Run(UpdateService.GetReleaseNotes);

                            // Report a media-server startup failure now that there is a UI to show it in.
                            if (Api.ContentServer.StartupError != null)
                            {
                                await ShowModal("Local server unavailable", Api.ContentServer.StartupError, "error");
                            }

                            // Scan for recordings whose metadata went missing. This runs on the
                            // first connection rather than at startup so the prompt is not sent
                            // before a frontend exists to receive it.
                            if (Interlocked.Exchange(ref orphanScanStarted, 1) == 0)
                            {
                                _ = Task.Run(RecoveryService.CheckForOrphanedFilesAsync);
                            }
                            break;
                        case "SetVideoLocation":
                            await SetVideoLocationAsync();
                            Log.Information("SetVideoLocation command received.");
                            break;
                        case "SetCacheLocation":
                            await SetCacheLocationAsync();
                            Log.Information("SetCacheLocation command received.");
                            break;
                        case "UpdateSettings":
                            root.TryGetProperty("Parameters", out JsonElement settingsParameterElement);
                            Log.Information("UpdateSettings command received.");
                            await SettingsService.HandleUpdateSettings(settingsParameterElement);
                            break;
                        case "AddBookmark":
                            root.TryGetProperty("Parameters", out JsonElement bookmarkParameterElement);
                            await ContentService.HandleAddBookmark(bookmarkParameterElement);
                            Log.Information("AddBookmark command received.");
                            break;
                        case "DeleteBookmark":
                            root.TryGetProperty("Parameters", out JsonElement deleteBookmarkParameterElement);
                            await ContentService.HandleDeleteBookmark(deleteBookmarkParameterElement);
                            Log.Information("DeleteBookmark command received.");
                            break;
                        case "RenameContent":
                            root.TryGetProperty("Parameters", out JsonElement renameContentParameterElement);
                            await ContentService.HandleRenameContent(renameContentParameterElement);
                            Log.Information("RenameContent command received.");
                            break;
                        case "ImportFile":
                            var importParameters = CloneParameters();
                            _ = Task.Run(() => ImportService.HandleImportFile(importParameters));
                            Log.Information("ImportFile command received.");
                            break;
                        case "StorageWarningConfirm":
                            var storageWarningParameters = CloneParameters();
                            _ = Task.Run(() => StorageWarningService.HandleStorageWarningConfirm(storageWarningParameters));
                            Log.Information("StorageWarningConfirm command received.");
                            break;
                        case "RecoveryConfirm":
                            var recoveryParameters = CloneParameters();
                            _ = Task.Run(() => RecoveryService.HandleRecoveryConfirm(recoveryParameters));
                            Log.Information("RecoveryConfirm command received.");
                            break;
                        case "ApplyVideoPreset":
                            if (root.TryGetProperty("Parameters", out var videoPresetParams) &&
                                videoPresetParams.TryGetProperty("preset", out var videoPresetEl))
                            {
                                string? videoPreset = videoPresetEl.GetString();
                                if (!string.IsNullOrEmpty(videoPreset))
                                {
                                    await PresetsService.ApplyVideoPreset(videoPreset);
                                }
                            }
                            break;
                        case "ApplyClipPreset":
                            if (root.TryGetProperty("Parameters", out var clipPresetParams) &&
                                clipPresetParams.TryGetProperty("preset", out var clipPresetEl))
                            {
                                string? clipPreset = clipPresetEl.GetString();
                                if (!string.IsNullOrEmpty(clipPreset))
                                {
                                    await PresetsService.ApplyClipPreset(clipPreset);
                                }
                            }
                            break;
                        default:
                            Log.Information($"Unknown method: {method}");
                            break;
                    }
                }
                else
                {
                    Log.Information("Method property not found in message.");
                }
            }
            catch (JsonException ex)
            {
                Log.Error($"Failed to parse message as JSON: {ex.Message}");
            }
            catch (Exception ex)
            {
                Log.Error($"Unhandled exception in message handler: {ex.Message}");
                Log.Error($"Stack trace: {ex.StackTrace}");
            }
        }
        private static async Task HandleCompressVideo(JsonElement message)
        {
            Log.Information($"CompressVideo: {message}");
            if (!message.TryGetProperty("FilePath", out JsonElement filePathElement) ||
                filePathElement.ValueKind != JsonValueKind.String)
            {
                Log.Warning("CompressVideo message is missing a FilePath.");
                return;
            }

            await CompressionService.CompressVideo(filePathElement.GetString()!);
        }

        private static async Task HandleCreateClip(JsonElement message)
        {
            Log.Information($"{message}");

            if (message.TryGetProperty("Segments", out JsonElement segmentsElement))
            {
                var segments = new List<Segment>();
                foreach (var segmentElement in segmentsElement.EnumerateArray())
                {
                    if (segmentElement.TryGetProperty("id", out JsonElement idElement) &&
                        segmentElement.TryGetProperty("startTime", out JsonElement startTimeElement) &&
                        segmentElement.TryGetProperty("endTime", out JsonElement endTimeElement) &&
                        segmentElement.TryGetProperty("fileName", out JsonElement fileNameElement) &&
                        segmentElement.TryGetProperty("type", out JsonElement videoTypeElement) &&
                        segmentElement.TryGetProperty("game", out JsonElement gameElement) &&
                        segmentElement.TryGetProperty("title", out JsonElement titleElement))
                    {
                        long id = idElement.GetInt64();
                        double startTime = startTimeElement.GetDouble();
                        double endTime = endTimeElement.GetDouble();
                        string fileName = fileNameElement.GetString()!;
                        string type = videoTypeElement.GetString()!;
                        string game = gameElement.GetString()!;
                        string title = titleElement.GetString() ?? string.Empty;
                        int? igdbId = segmentElement.TryGetProperty("igdbId", out JsonElement igdbIdElement) && igdbIdElement.ValueKind == JsonValueKind.Number
                            ? igdbIdElement.GetInt32()
                            : null;
                        string? filePath = segmentElement.TryGetProperty("filePath", out JsonElement filePathElement)
                            ? filePathElement.GetString()
                            : null;
                        List<int>? mutedAudioTracks = null;
                        if (segmentElement.TryGetProperty("mutedAudioTracks", out JsonElement mutedEl)
                            && mutedEl.ValueKind == JsonValueKind.Array)
                        {
                            mutedAudioTracks = mutedEl.EnumerateArray().Select(e => e.GetInt32()).ToList();
                        }
                        Dictionary<int, double>? audioTrackVolumes = null;
                        if (segmentElement.TryGetProperty("audioTrackVolumes", out JsonElement volEl)
                            && volEl.ValueKind == JsonValueKind.Object)
                        {
                            audioTrackVolumes = new Dictionary<int, double>();
                            foreach (var prop in volEl.EnumerateObject())
                            {
                                if (int.TryParse(prop.Name, out int trackIdx) && prop.Value.TryGetDouble(out double vol))
                                    audioTrackVolumes[trackIdx] = vol;
                            }
                        }

                        // Create a new Segment instance with all required properties.
                        segments.Add(new Segment
                        {
                            Id = id,
                            Type = type,
                            StartTime = startTime,
                            EndTime = endTime,
                            FileName = fileName,
                            FilePath = filePath,
                            Game = game,
                            Title = title,
                            IgdbId = igdbId,
                            MutedAudioTracks = mutedAudioTracks,
                            AudioTrackVolumes = audioTrackVolumes
                        });
                    }
                }

                int? maxSizeMb = null;
                if (message.TryGetProperty("MaxSizeMb", out var sizeElement) && sizeElement.ValueKind != JsonValueKind.Null)
                {
                    maxSizeMb = sizeElement.ValueKind == JsonValueKind.Number && sizeElement.TryGetInt32(out int size)
                        ? size
                        : 0;
                }

                await ClipService.CreateClips(segments, maxSizeMb);
            }
            else
            {
                Log.Information("Segments property not found in CreateClip message.");
            }
        }

        public static async Task HandleDeleteContent(JsonElement message)
        {
            Log.Information($"Handling DeleteContent with message: {message}");

            // Extract FileName and ContentType
            if (message.TryGetProperty("FileName", out JsonElement fileNameElement) &&
                message.TryGetProperty("ContentType", out JsonElement contentTypeElement))
            {
                string fileName = fileNameElement.GetString()!;
                string contentTypeStr = contentTypeElement.GetString()!;

                if (Enum.TryParse(contentTypeStr, true, out Content.ContentType contentType))
                {
                    Content? content = AppState.Instance.Content.FirstOrDefault(c =>
                        c.FileName == fileName && c.Type == contentType);

                    if (content != null && !string.IsNullOrEmpty(content.FilePath))
                    {
                        await ContentService.DeleteContent(content.FilePath, contentType);
                    }
                    else
                    {
                        Log.Warning($"Content not found in state for deletion: {fileName} ({contentTypeStr})");
                    }
                }
                else
                {
                    Log.Error($"Invalid ContentType provided: {contentTypeStr}");
                }
            }
            else
            {
                Log.Information("FileName or ContentType property not found in DeleteContent message.");
            }
        }

        public static async Task HandleDeleteMultipleContent(JsonElement message)
        {
            Log.Information($"Handling DeleteMultipleContent with message: {message}");

            if (!message.TryGetProperty("Items", out JsonElement itemsElement))
            {
                Log.Information("Items property not found in DeleteMultipleContent message.");
                return;
            }

            // Use bulk update to prevent multiple frontend updates
            Settings.Instance._isBulkUpdating = true;
            try
            {
                foreach (var item in itemsElement.EnumerateArray())
                {
                    if (item.TryGetProperty("FileName", out JsonElement fileNameElement) &&
                        item.TryGetProperty("ContentType", out JsonElement contentTypeElement))
                    {
                        string fileName = fileNameElement.GetString()!;
                        string contentTypeStr = contentTypeElement.GetString()!;

                        if (Enum.TryParse(contentTypeStr, true, out Content.ContentType contentType))
                        {
                            Content? content = AppState.Instance.Content.FirstOrDefault(c =>
                                c.FileName == fileName && c.Type == contentType);

                            if (content != null && !string.IsNullOrEmpty(content.FilePath))
                            {
                                await ContentService.DeleteContent(content.FilePath, contentType, sendToFrontend: false);
                                Log.Information($"Deleted content: {fileName}");
                            }
                            else
                            {
                                Log.Warning($"Content not found in state for deletion: {fileName} ({contentTypeStr})");
                            }
                        }
                        else
                        {
                            Log.Error($"Invalid ContentType provided: {contentTypeStr}");
                        }
                    }
                }
            }
            finally
            {
                Settings.Instance._isBulkUpdating = false;
                // Reload content and send single update to frontend
                await SettingsService.LoadContentFromFolderIntoState(true);
            }
        }

        /// <summary>
        /// Shows a folder picker on a dedicated STA thread and returns the chosen path, or
        /// null if the user cancelled. Websocket commands are handled on thread-pool threads,
        /// which are MTA, and FolderBrowserDialog refuses to open from one.
        /// </summary>
        private static Task<string?> PickFolderAsync(string description)
        {
            // Continuations run off the dialog thread so the caller's remaining work does not
            // resume on it.
            var tcs = new TaskCompletionSource<string?>(TaskCreationOptions.RunContinuationsAsynchronously);

            var staThread = new Thread(() =>
            {
                try
                {
                    using var fbd = new FolderBrowserDialog
                    {
                        Description = description,
                        RootFolder = Environment.SpecialFolder.Desktop
                    };

                    tcs.SetResult(fbd.ShowDialog() == DialogResult.OK ? fbd.SelectedPath : null);
                }
                catch (Exception ex)
                {
                    tcs.SetException(ex);
                }
            })
            {
                IsBackground = true
            };

            staThread.SetApartmentState(ApartmentState.STA);
            staThread.Start();

            return tcs.Task;
        }

        private static async Task SetVideoLocationAsync()
        {
            string? chosenPath = await PickFolderAsync("Select a folder to set as the video location.");
            if (chosenPath == null)
            {
                Log.Information("Folder selection was canceled.");
                return;
            }

            string selectedPath = Shared.PathUtils.Normalize(chosenPath);
            Log.Information($"Selected Folder: {selectedPath}");

            // Check if the new folder would exceed storage limit
            bool shouldProceed = await StorageWarningService.CheckContentFolderChange(selectedPath);
            if (shouldProceed)
            {
                Settings.Instance.ContentFolder = selectedPath;
                SettingsService.SaveSettings();
                await SettingsService.LoadContentFromFolderIntoState(true);
                await SendSettingsToFrontend("Content folder changed");
            }
            // If not proceeding, a warning modal was sent to the frontend
        }

        private static async Task SetCacheLocationAsync()
        {
            string? chosenPath = await PickFolderAsync("Select a folder for metadata, thumbnails, and waveforms.");
            if (chosenPath == null)
            {
                Log.Information("Cache folder selection was canceled.");
                return;
            }

            string selectedPath = Shared.PathUtils.Normalize(chosenPath);
            string oldCacheFolder = Settings.Instance.CacheFolder;
            Log.Information($"Selected Cache Folder: {selectedPath}");

            Settings.Instance.CacheFolder = selectedPath;
            SettingsService.SaveSettings();

            // Migrate cache contents to new folder
            await SettingsService.MigrateCacheFolder(oldCacheFolder, selectedPath);

            await SendSettingsToFrontend("Cache folder changed");
        }

        public static async Task StartWebsocket()
        {
            HttpListener listener = new HttpListener();
            listener.Prefixes.Add("http://localhost:44030/");

            try
            {
                listener.Start();
            }
            catch (Exception ex)
            {
                // This runs as a fire-and-forget task, so an escaping exception here would
                // leave the UI stuck on "Reconnecting" with nothing written to the log.
                Log.Fatal(ex, "Could not start the WebSocket server on port 44030. Another program is likely using it, and the ScreenLoop window will not be able to connect until it is free.");
                return;
            }

            Log.Information("WebSocket server started at ws://localhost:44030/");

            try
            {
                while (true)
                {
                    HttpListenerContext context = await listener.GetContextAsync();

                    if (context.Request.IsWebSocketRequest)
                    {
                        if (!IsTrustedOrigin(context.Request.Headers["Origin"]))
                        {
                            Log.Warning("Rejected WebSocket connection from untrusted origin {Origin}", context.Request.Headers["Origin"] ?? "<missing>");
                            context.Response.StatusCode = (int)HttpStatusCode.Forbidden;
                            context.Response.Close();
                            continue;
                        }

                        Log.Information("Received WebSocket connection request");

                        // Close the current WebSocket if already active
                        if (activeWebSocket != null && activeWebSocket.State == WebSocketState.Open)
                        {
                            await activeWebSocket.CloseAsync(WebSocketCloseStatus.NormalClosure, "New connection", CancellationToken.None);
                            Log.Information("Closed previous WebSocket connection.");
                        }

                        HttpListenerWebSocketContext wsContext = await context.AcceptWebSocketAsync(null);
                        activeWebSocket = wsContext.WebSocket;

                        Log.Information("WebSocket connection established");
                        await HandleWebSocketAsync(activeWebSocket);
                    }
                    else
                    {
                        Log.Information("Invalid request: Not a WebSocket request");
                        context.Response.StatusCode = 400;
                        context.Response.Close();
                    }
                }
            }
            catch (Exception ex)
            {
                Log.Information($"Exception in StartWebsocket: {ex.Message}");
                if (ex.StackTrace != null)
                {
                    Log.Information(ex.StackTrace);
                }
            }
        }

        // Old frontends still target ws://localhost:5000/ from the previous port. Pushing AppVersion forces a reload via the version-mismatch path in WebSocketContext.tsx.
        public static async Task StartLegacyPortFallback()
        {
            HttpListener listener = new HttpListener();
            listener.Prefixes.Add("http://localhost:5000/");
            try
            {
                listener.Start();
            }
            catch (Exception ex)
            {
                Log.Warning($"Legacy port 5000 fallback could not start: {ex.Message}");
                return;
            }
            Log.Information("Legacy fallback listening on ws://localhost:5000/ (version-mismatch trigger only)");

            while (true)
            {
                try
                {
                    HttpListenerContext context = await listener.GetContextAsync();
                    if (!context.Request.IsWebSocketRequest)
                    {
                        context.Response.StatusCode = 400;
                        context.Response.Close();
                        continue;
                    }

                    if (!IsTrustedOrigin(context.Request.Headers["Origin"]))
                    {
                        Log.Warning("Rejected legacy WebSocket connection from untrusted origin {Origin}", context.Request.Headers["Origin"] ?? "<missing>");
                        context.Response.StatusCode = (int)HttpStatusCode.Forbidden;
                        context.Response.Close();
                        continue;
                    }

                    HttpListenerWebSocketContext wsContext = await context.AcceptWebSocketAsync(null);
                    WebSocket socket = wsContext.WebSocket;

                    string version = UpdateService.UpdateManager.CurrentVersion?.ToString() ?? "0.0.0";
                    var payload = new { method = "AppVersion", content = new { version } };
                    byte[] buffer = JsonSerializer.SerializeToUtf8Bytes(payload, jsonOptions);

                    try
                    {
                        await socket.SendAsync(buffer, WebSocketMessageType.Text, true, CancellationToken.None);
                        await socket.CloseAsync(WebSocketCloseStatus.NormalClosure, "Port moved - reload", CancellationToken.None);
                        Log.Information("Legacy port: pushed AppVersion to old frontend and closed.");
                    }
                    catch (Exception ex)
                    {
                        Log.Warning($"Legacy port send failed: {ex.Message}");
                    }
                    finally
                    {
                        socket.Dispose();
                    }
                }
                catch (Exception ex)
                {
                    Log.Warning($"Legacy port loop error: {ex.Message}");
                }
            }
        }

        private static async Task HandleWebSocketAsync(WebSocket webSocket)
        {
            byte[] buffer = new byte[4096];
            const int maxMessageBytes = 1024 * 1024;
            try
            {
                while (webSocket.State == WebSocketState.Open)
                {
                    using var messageBuffer = new MemoryStream();
                    WebSocketReceiveResult result;
                    do
                    {
                        result = await webSocket.ReceiveAsync(new ArraySegment<byte>(buffer), CancellationToken.None);
                        if (result.MessageType == WebSocketMessageType.Close)
                            break;

                        if (messageBuffer.Length + result.Count > maxMessageBytes)
                        {
                            await webSocket.CloseAsync(WebSocketCloseStatus.MessageTooBig, "Message exceeds 1 MB", CancellationToken.None);
                            return;
                        }

                        await messageBuffer.WriteAsync(buffer.AsMemory(0, result.Count));
                    }
                    while (!result.EndOfMessage);

                    if (result.MessageType == WebSocketMessageType.Close)
                    {
                        Log.Information("Client initiated WebSocket closure.");
                        await webSocket.CloseAsync(WebSocketCloseStatus.NormalClosure, "Client initiated closure", CancellationToken.None);
                    }
                    else if (result.MessageType != WebSocketMessageType.Text)
                    {
                        await webSocket.CloseAsync(WebSocketCloseStatus.InvalidMessageType, "Text messages only", CancellationToken.None);
                        return;
                    }
                    else
                    {
                        string receivedMessage = Encoding.UTF8.GetString(messageBuffer.GetBuffer(), 0, checked((int)messageBuffer.Length));
                        if (receivedMessage == "ping")
                        {
                            await SendRawMessage(webSocket, "pong");
                        }
                        else
                        {
                            await HandleMessage(receivedMessage);
                        }
                    }
                }
            }
            catch (WebSocketException wsEx)
            {
                Log.Information($"WebSocketException in HandleWebSocketAsync: {wsEx.Message}");
                Log.Information($"WebSocket state at exception: {webSocket.State}");
                if (wsEx.InnerException != null)
                {
                    Log.Information($"Inner exception: {wsEx.InnerException.Message}");
                }
            }
            catch (Exception ex)
            {
                Log.Information($"General exception in HandleWebSocketAsync: {ex.Message}");
            }
            finally
            {
                if (webSocket.State != WebSocketState.Closed && webSocket.State != WebSocketState.Aborted)
                {
                    await webSocket.CloseAsync(WebSocketCloseStatus.InternalServerError, "Server-side error", CancellationToken.None);
                }
                Log.Information("WebSocket connection closed.");
            }
        }

        public static async Task SendFrontendMessage(string method, object content)
        {
            // State is resynchronized by NewConnection. Do not queue messages while the
            // window is closed/minimized, otherwise periodic state producers can build a
            // many-minute backlog behind the send lock.
            if (activeWebSocket?.State != WebSocketState.Open)
                return;

            await sendLock.WaitAsync();
            try
            {
                if (activeWebSocket?.State == WebSocketState.Open)
                {
                    var message = new { method, content };
                    byte[] buffer = JsonSerializer.SerializeToUtf8Bytes(message, jsonOptions);
                    await activeWebSocket.SendAsync(
                        buffer,
                        WebSocketMessageType.Text,
                        endOfMessage: true,
                        cancellationToken: CancellationToken.None
                    );
                }
            }
            catch (Exception ex)
            {
                Log.Error($"Error sending message: {ex.Message}");
            }
            finally
            {
                sendLock.Release();
            }
        }

        public static async Task ShowModal(string title, string description, string type = "info", string? subtitle = null)
        {
            // Validate the modal type
            if (type != "info" && type != "warning" && type != "error")
            {
                Log.Warning($"Invalid modal type '{type}'. Defaulting to 'info'.");
                type = "info";
            }

            var modalContent = new
            {
                title,
                subtitle,
                description,
                type
            };

            await SendFrontendMessage("ShowModal", modalContent);
            Log.Information($"Sent modal to frontend: {title} ({type})");
        }

        public static async Task SendSettingsToFrontend(string cause)
        {
            if (!Program.hasLoadedInitialSettings || Settings.Instance._isBulkUpdating)
                return;

            Log.Information("Sending settings to frontend ({Cause})", cause);
            var frontendSettings = JsonSerializer.SerializeToNode(Settings.Instance, jsonOptions)?.AsObject();
            frontendSettings?.Remove("auth");
            await SendFrontendMessage("Settings", frontendSettings ?? new JsonObject());
        }

        /// <summary>
        /// Sends only the output meter level. Kept separate from the state broadcast because
        /// it fires several times a second and the full state carries the content library.
        /// Samples are dropped while a send is in flight: a meter reading is only useful
        /// while it is current, so a backlog behind the send lock would be worse than a gap.
        /// </summary>
        public static async Task SendSystemAudioLevel(double level)
        {
            if (!Program.hasLoadedInitialSettings)
                return;

            if (Interlocked.CompareExchange(ref audioLevelSendRunning, 1, 0) != 0)
                return;

            try
            {
                await SendFrontendMessage("SystemAudioLevel", new { level });
            }
            finally
            {
                Interlocked.Exchange(ref audioLevelSendRunning, 0);
            }
        }

        public static async Task SendStateToFrontend(string cause)
        {
            if (!Program.hasLoadedInitialSettings || Settings.Instance._isBulkUpdating)
                return;

            Log.Information("Sending state to frontend ({Cause})", cause);
            Interlocked.Exchange(ref stateSendPending, 1);
            if (Interlocked.CompareExchange(ref stateSendRunning, 1, 0) != 0)
                return;

            try
            {
                do
                {
                    Interlocked.Exchange(ref stateSendPending, 0);
                    await SendFrontendMessage("State", AppState.Instance);
                }
                while (Interlocked.CompareExchange(ref stateSendPending, 0, 1) == 1);
            }
            finally
            {
                Interlocked.Exchange(ref stateSendRunning, 0);
                // Close the small race where a producer marked an update pending after
                // the loop check but before the running flag was released.
                if (Interlocked.CompareExchange(ref stateSendPending, 0, 1) == 1)
                    _ = SendStateToFrontend("Coalesced state update");
            }
        }

        private static async Task SendRawMessage(WebSocket webSocket, string message)
        {
            await sendLock.WaitAsync();
            try
            {
                if (webSocket.State == WebSocketState.Open)
                    await webSocket.SendAsync(Encoding.UTF8.GetBytes(message), WebSocketMessageType.Text, true, CancellationToken.None);
            }
            finally
            {
                sendLock.Release();
            }
        }

        private static bool IsTrustedOrigin(string? origin)
        {
            if (string.IsNullOrEmpty(trustedOrigin) || string.IsNullOrEmpty(origin))
                return false;

            return Uri.TryCreate(origin, UriKind.Absolute, out var uri) &&
                   string.Equals(uri.GetLeftPart(UriPartial.Authority), trustedOrigin, StringComparison.OrdinalIgnoreCase);
        }

    }
}
