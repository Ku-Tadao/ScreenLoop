using System.Net.WebSockets;
using System.Net;
using System.Text;
using System.Text.Json;
using Serilog;
using System.Diagnostics;
using ScreenLoop.Backend.Services;
using ScreenLoop.Backend.Core.Models;
using ScreenLoop.Backend.Media;
using ScreenLoop.Backend.Utils;
using ScreenLoop.Backend.Recorder;
using ScreenLoop.Backend.Windows.Input;
using ScreenLoop.Backend.Windows.Storage;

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
        private static int stateResyncRequested;
        private static JsonElement? sentState;
        private static WebSocket? sentStateSocket;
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
            if (string.IsNullOrEmpty(message))
            {
                Log.Information("Received empty message.");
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

                    Log.Information("Websocket message received: " + GeneralUtils.RedactSensitiveInfo(message));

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
                        case "CompressVideo":
                            var compressParameters = CloneParameters();
                            _ = Task.Run(() => HandleCompressVideo(compressParameters));
                            break;
                        case "ApplyUpdate":
                            // Waits for OBS to stop, which must not freeze the window.
                            _ = Task.Run(UpdateService.ApplyUpdate);
                            break;
                        case "CheckForUpdates":
                            Log.Information("CheckForUpdates command received.");
                            _ = Task.Run(UpdateService.UpdateAppIfNecessary);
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
                        case "OpenFileLocation":
                            root.TryGetProperty("Parameters", out JsonElement openFileLocationParameterElement);
                            openFileLocationParameterElement.TryGetProperty("FilePath", out JsonElement filePathElement);
                            if (File.Exists(filePathElement.ToString()))
                                Process.Start("explorer.exe", $"/select,\"{filePathElement.ToString().Replace("/", "\\")}\"");
                            else
                                Log.Warning($"File not found to show in its folder: {filePathElement}");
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
                            Interlocked.Exchange(ref stateResyncRequested, 1);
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

                            await UpdateService.AnnounceReadyUpdate();
                            _ = Task.Run(async () =>
                            {
                                await UpdateService.GetReleaseNotes();
                                await UpdateService.ShowReleaseNotesAfterUpdate();
                            });

                            // Report a media-server startup failure now that there is a UI to show it in.
                            if (Api.ContentServer.StartupError != null)
                            {
                                await ShowModal("Local server unavailable", Api.ContentServer.StartupError, "error");
                            }

                            if (SettingsService.LoadProblem != null)
                            {
                                await ShowModal("Settings problem", SettingsService.LoadProblem, "warning");
                                SettingsService.LoadProblem = null; // once, not on every reload of the page
                            }

                            if (!Program.FoldersReady.IsCompleted)
                            {
                                await ShowModal("Recordings folder unavailable", StorageService.FolderUnavailableMessage, "error");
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
                        case "SuspendHotkeys":
                            KeybindCaptureService.SetSuspended(root.GetProperty("Parameters").GetProperty("suspended").GetBoolean());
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
            int failedCount = 0;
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
                                if (File.Exists(content.FilePath)) failedCount++;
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

            if (failedCount > 0)
            {
                await ShowModal("Delete failed", $"{failedCount} {(failedCount == 1 ? "video" : "videos")} could not be deleted. Another app may be using the file.", "error");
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

            while (true)
            {
                try
                {
                    HttpListenerContext context = await listener.GetContextAsync();

                    if (!context.Request.IsWebSocketRequest)
                    {
                        Log.Information("Invalid request: Not a WebSocket request");
                        context.Response.StatusCode = 400;
                        context.Response.Close();
                        continue;
                    }

                    if (!IsTrustedOrigin(context.Request.Headers["Origin"]))
                    {
                        Log.Warning("Rejected WebSocket connection from untrusted origin {Origin}", context.Request.Headers["Origin"] ?? "<missing>");
                        context.Response.StatusCode = (int)HttpStatusCode.Forbidden;
                        context.Response.Close();
                        continue;
                    }

                    WebSocket socket = (await context.AcceptWebSocketAsync(null)).WebSocket;

                    // There is one window, so the newest connection wins. The old one is usually
                    // half-open by now: aborting it also frees a send stuck on it, which would
                    // otherwise keep the send lock from the new connection.
                    WebSocket? previous = activeWebSocket;
                    activeWebSocket = socket;
                    if (previous != null)
                    {
                        previous.Abort();
                        Log.Information("Replaced the previous WebSocket connection.");
                    }

                    Log.Information("WebSocket connection established");
                    _ = HandleWebSocketAsync(socket);
                }
                catch (Exception ex)
                {
                    // One failed handshake must not end the server: the UI would never reconnect.
                    Log.Error(ex, "Failed to accept a WebSocket connection");
                    await Task.Delay(500);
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
                            await CloseSocket(webSocket, WebSocketCloseStatus.MessageTooBig, "Message exceeds 1 MB");
                            return;
                        }

                        await messageBuffer.WriteAsync(buffer.AsMemory(0, result.Count));
                    }
                    while (!result.EndOfMessage);

                    if (result.MessageType == WebSocketMessageType.Close)
                    {
                        Log.Information("Client initiated WebSocket closure.");
                        await CloseSocket(webSocket, WebSocketCloseStatus.NormalClosure, "Client initiated closure");
                    }
                    else if (result.MessageType != WebSocketMessageType.Text)
                    {
                        await CloseSocket(webSocket, WebSocketCloseStatus.InvalidMessageType, "Text messages only");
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
                Interlocked.CompareExchange(ref activeWebSocket, null, webSocket);
                webSocket.Dispose();
                KeybindCaptureService.SetSuspended(false); // the page is gone and can't do it any more
                Log.Information("WebSocket connection closed.");
            }
        }

        private static async Task CloseSocket(WebSocket webSocket, WebSocketCloseStatus status, string description)
        {
            // Bounded, because a peer that is already gone never answers the close handshake.
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(2));
            await sendLock.WaitAsync(timeout.Token);
            try
            {
                await webSocket.CloseAsync(status, description, timeout.Token);
            }
            finally
            {
                sendLock.Release();
            }
        }

        public static Task SendFrontendMessage(string method, object content) =>
            TrySendMessage(activeWebSocket, method, content);

        private static async Task<bool> TrySendMessage(WebSocket? webSocket, string method, object content)
        {
            // State is resynchronized by NewConnection. Do not queue messages while the
            // window is closed/minimized, otherwise periodic state producers can build a
            // many-minute backlog behind the send lock.
            if (webSocket?.State != WebSocketState.Open)
                return false;

            await sendLock.WaitAsync();
            try
            {
                if (webSocket.State != WebSocketState.Open)
                    return false;

                // Serialized inside the lock so the last message on the wire is also the newest.
                byte[] buffer = JsonSerializer.SerializeToUtf8Bytes(new { method, content }, jsonOptions);
                await webSocket.SendAsync(buffer, WebSocketMessageType.Text, endOfMessage: true, CancellationToken.None);
                return true;
            }
            catch (Exception ex)
            {
                Log.Error($"Error sending message: {ex.Message}");
                return false;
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
            if (!Program.hasLoadedInitialSettings || Settings.Instance._isBulkUpdating || activeWebSocket == null)
                return;

            Log.Information("Sending settings to frontend ({Cause})", cause);
            await SendFrontendMessage("Settings", Settings.Instance);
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

        /// <summary>
        /// Sends the state properties that changed since the last send. The frontend merges them
        /// into what it has, and a new connection starts from nothing, so it gets all of them.
        /// </summary>
        public static async Task SendStateToFrontend(string cause)
        {
            if (!Program.hasLoadedInitialSettings || Settings.Instance._isBulkUpdating)
                return;

            Interlocked.Exchange(ref stateSendPending, 1);
            if (Interlocked.CompareExchange(ref stateSendRunning, 1, 0) != 0)
                return;

            try
            {
                do
                {
                    Interlocked.Exchange(ref stateSendPending, 0);
                    await SendStateChanges(cause);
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

        // Only ever runs once at a time (stateSendRunning), so sentState needs no lock.
        private static async Task SendStateChanges(string cause)
        {
            // An unread library looks like an empty one, and the UI would show it as such.
            await SettingsService.ContentLoaded;

            WebSocket? webSocket = activeWebSocket;
            if (webSocket?.State != WebSocketState.Open)
                return;

            try
            {
                if (Interlocked.Exchange(ref stateResyncRequested, 0) == 1 || webSocket != sentStateSocket)
                {
                    sentState = null;
                    sentStateSocket = webSocket;
                }

                // Compared as JSON because content items are edited in place.
                JsonElement state = JsonSerializer.SerializeToElement(AppState.Instance, jsonOptions);
                var changes = StateDiff.GetChanges(sentState, state);
                if (changes.Count == 0)
                    return;

                Log.Information("Sending state to frontend ({Cause}): {Properties}", cause, string.Join(", ", changes.Keys));
                if (await TrySendMessage(webSocket, "State", changes))
                    sentState = state;
            }
            catch (Exception ex)
            {
                Log.Error(ex, "Failed to send state to frontend");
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
