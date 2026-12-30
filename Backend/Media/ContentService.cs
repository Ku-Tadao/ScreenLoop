using ScreenLoop.Backend.App;
using ScreenLoop.Backend.Core.Models;
using ScreenLoop.Backend.Services;
using ScreenLoop.Backend.Shared;
using ScreenLoop.Backend.Windows.Storage;
using Serilog;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text.Json;

namespace ScreenLoop.Backend.Media
{
    internal class ContentService
    {
        private static readonly JsonSerializerOptions _jsonOptions = new JsonSerializerOptions
        {
            WriteIndented = true
        };

        // Bookmarks, renames and favorites arrive on their own threads and each rewrites the
        // whole file, so an unguarded pair would lose one of the two changes.
        private static readonly SemaphoreSlim _metadataLock = new(1, 1);

        /// <summary>Goes up with every edit, so a library load can tell that it may have read an older version.</summary>
        public static int MetadataEdits => Volatile.Read(ref _metadataEdits);
        private static int _metadataEdits;

        /// <summary>
        /// Writes to a temporary file and swaps it in, so a crash or a full disk leaves the
        /// previous metadata intact instead of a half-written file.
        /// </summary>
        private static async Task WriteMetadata(string metadataFilePath, Content content)
        {
            // Not ".json": the library loader reads every one of those.
            string tempPath = metadataFilePath + ".tmp";
            try
            {
                await using (var stream = File.Create(tempPath))
                {
                    await JsonSerializer.SerializeAsync(stream, content, _jsonOptions);
                    stream.Flush(flushToDisk: true);
                }

                for (int attempt = 1; ; attempt++)
                {
                    try
                    {
                        File.Move(tempPath, metadataFilePath, true);
                        return;
                    }
                    catch (Exception ex) when (attempt < 20 && ex is IOException or UnauthorizedAccessException)
                    {
                        // The library loader has the old file open for a moment.
                        await Task.Delay(25);
                    }
                }
            }
            finally
            {
                File.Delete(tempPath);
            }
        }

        /// <summary>
        /// Writes the metadata of a video. Returns false when that failed.
        /// </summary>
        public static async Task<bool> CreateMetadataFile(string filePath, Content.ContentType type, string game, List<Bookmark>? bookmarks = null, string? title = null, DateTime? createdAt = null, int? igdbId = null, bool isImported = false, List<string>? audioTrackNames = null, bool isFavorite = false)
        {
            bookmarks ??= [];
            filePath = PathUtils.Normalize(filePath);

            try
            {
                // Ensure the video file exists
                if (!File.Exists(filePath))
                {
                    Log.Information($"Video file not found: {filePath}");
                    return false;
                }

                // Get the directory and file name
                string contentFileName = Path.GetFileNameWithoutExtension(filePath);

                // Ensure the metadata folder exists
                string metadataFolderPath = FolderNames.GetMetadataFolderPath(type);
                if (!Directory.Exists(metadataFolderPath))
                {
                    Directory.CreateDirectory(metadataFolderPath);
                }

                // Create the metadata file
                string metadataFilePath = PathUtils.Combine(metadataFolderPath, $"{contentFileName}.json");
                var (displaySize, sizeKb) = GetFileSize(filePath);

                var duration = await GetVideoDurationAsync(filePath);
                var metadataContent = new Content
                {
                    Type = type,
                    Title = title ?? string.Empty,
                    Game = game,
                    Bookmarks = bookmarks,
                    FileName = contentFileName,
                    FilePath = filePath,
                    FileSize = displaySize,
                    FileSizeKb = sizeKb,
                    CreatedAt = createdAt ?? DateTime.Now,
                    Duration = duration,
                    AudioTrackNames = audioTrackNames,
                    IgdbId = igdbId,
                    IsImported = isImported,
                    IsFavorite = isFavorite
                };

                await _metadataLock.WaitAsync();
                try
                {
                    await WriteMetadata(metadataFilePath, metadataContent);
                }
                finally
                {
                    _metadataLock.Release();
                }
                Log.Information($"Metadata file created at: {metadataFilePath}");
                return true;
            }
            catch (Exception ex)
            {
                Log.Error($"Error creating metadata file: {ex.Message}");
                return false;
            }
        }

        public static async Task<Content?> UpdateMetadataFile(string metadataFilePath, Action<Content> updateAction)
        {
            await _metadataLock.WaitAsync();
            try
            {
                if (!File.Exists(metadataFilePath))
                {
                    Log.Error($"Metadata file not found: {metadataFilePath}");
                    return null;
                }

                // Read and deserialize
                string metadataJson = await File.ReadAllTextAsync(metadataFilePath);
                var content = System.Text.Json.JsonSerializer.Deserialize<Content>(metadataJson);

                if (content == null)
                {
                    Log.Error($"Failed to deserialize metadata: {metadataFilePath}");
                    return null;
                }

                // Apply the update
                updateAction(content);

                await WriteMetadata(metadataFilePath, content);
                Interlocked.Increment(ref _metadataEdits);

                return content;
            }
            catch (Exception ex)
            {
                Log.Error($"Error updating metadata file {metadataFilePath}: {ex.Message}");
                return null;
            }
            finally
            {
                _metadataLock.Release();
            }
        }

        /// <summary>
        /// The names of the audio tracks, which turn on the per-track mix in the player, or null for a
        /// video with fewer than two. OBS stores them where ffmpeg does not look, so the MP4 is read
        /// first; ffmpeg only fills in the tracks without a name.
        /// </summary>
        public static async Task<List<string>?> ReadAudioTrackNames(string filePath)
        {
            var names = await Mp4BoxReader.ReadAudioTrackNamesAsync(filePath);
            if (names == null) return null;

            if (names.Exists(string.IsNullOrWhiteSpace))
            {
                try
                {
                    var ffmpegNames = FFmpegService.ExtractAudioTrackNames(await FFmpegService.GetMetadata(filePath)) ?? [];
                    for (int t = 0; t < Math.Min(ffmpegNames.Count, names.Count); t++)
                    {
                        if (string.IsNullOrWhiteSpace(names[t])) names[t] = ffmpegNames[t];
                    }
                }
                catch (Exception ex)
                {
                    Log.Warning($"FFmpeg track-name fallback failed for {filePath}: {ex.Message}");
                }
            }

            var result = names.Select((name, t) => string.IsNullOrWhiteSpace(name) ? $"Track {t + 1}" : name).ToList();
            Log.Information($"Detected {result.Count} audio tracks in {filePath}: {string.Join(", ", result)}");
            return result;
        }

        /// <summary>
        /// Both at the same time: starting ffmpeg can take a second while the virus scanner reads it,
        /// longer than the work itself.
        /// </summary>
        public static Task CreateThumbnailAndWaveform(string filePath, Content.ContentType type) => Task.WhenAll(
            Task.Run(() => CreateThumbnail(filePath, type)), // Starting a process blocks its thread.
            CreateWaveformFile(filePath, type));

        public static async Task CreateThumbnail(string filePath, Content.ContentType type)
        {
            try
            {
                // Get the directory and file name
                string contentFileName = Path.GetFileNameWithoutExtension(filePath);

                // Ensure the thumbnails folder exists
                string thumbnailsFolderPath = FolderNames.GetThumbnailsFolderPath(type);
                if (!Directory.Exists(thumbnailsFolderPath))
                {
                    Directory.CreateDirectory(thumbnailsFolderPath);
                }

                // Define the output thumbnail file path
                string thumbnailFilePath = PathUtils.Combine(thumbnailsFolderPath, $"{contentFileName}.jpeg");

                if (!FFmpegService.FFmpegExists())
                {
                    Log.Information("FFmpeg binary not found!");
                    return;
                }

                await FFmpegService.CreateThumbnailFile(filePath, thumbnailFilePath);
                Log.Information($"Thumbnail successfully created at: {thumbnailFilePath}");
            }
            catch (Exception ex)
            {
                Log.Error($"Error creating thumbnail: {ex.Message}");
            }
        }

        public static async Task CreateWaveformFile(string videoFilePath, Content.ContentType type)
        {
            string? waveformJsonPathTemp = null;
            try
            {
                if (!FFmpegService.FFmpegExists())
                {
                    Log.Error($"FFmpeg executable not found at: {FFmpegService.GetFFmpegPath()}");
                    return;
                }
                if (!File.Exists(videoFilePath))
                {
                    Log.Error($"Video file not found at: {videoFilePath}");
                    return;
                }

                string contentFileName = Path.GetFileNameWithoutExtension(videoFilePath);

                // Ensure the waveforms folder exists
                string waveformFolderPath = FolderNames.GetWaveformsFolderPath(type);
                if (!Directory.Exists(waveformFolderPath))
                {
                    Directory.CreateDirectory(waveformFolderPath);
                }

                waveformJsonPathTemp = PathUtils.Combine(waveformFolderPath, $"{contentFileName}.peaks.temp.json");
                string waveformJsonPath = PathUtils.Combine(waveformFolderPath, $"{contentFileName}.peaks.json");

                // Decode audio to raw mono 16-bit PCM at a modest sample rate for efficiency.
                // A ScreenLoop recording starts with the Full Mix, which already holds the other
                // tracks. Other multi-track videos are mixed here, rather than ffmpeg silently
                // picking just one stream.
                const int sampleRate = 11025;
                const int samplesPerPixel = 221; // ~50 columns per second
                var audioTrackNames = await Mp4BoxReader.ReadAudioTrackNamesAsync(videoFilePath);
                int audioStreamCount = audioTrackNames == null || audioTrackNames[0] == "Full Mix" ? 1 : audioTrackNames.Count;

                // Min/max pairs as 8-bit integers, similar to audiowaveform output
                var data = new List<int>();
                await FFmpegService.ExtractPcmAudio(videoFilePath, async (pcm, token) =>
                {
                    // Whole columns only, so each read can be reduced on its own.
                    byte[] buffer = new byte[samplesPerPixel * sizeof(short) * 256];
                    int read;
                    do
                    {
                        read = await pcm.ReadAtLeastAsync(buffer, buffer.Length, throwOnEndOfStream: false, token);
                        AddPeaks(buffer.AsSpan(0, read), samplesPerPixel, data);
                    }
                    while (read == buffer.Length);
                }, sampleRate, audioStreamCount);

                if (data.Count == 0)
                {
                    Log.Warning("No audio samples found when generating waveform peaks.");
                }

                var wrapper = new
                {
                    version = 2,
                    channels = 1,
                    sample_rate = sampleRate,
                    samples_per_pixel = samplesPerPixel,
                    bits = 8,
                    length = data.Count,
                    data
                };
                // Serialize JSON
                var json = JsonSerializer.Serialize(wrapper);
                await File.WriteAllTextAsync(waveformJsonPathTemp, json);
                File.Move(waveformJsonPathTemp, waveformJsonPath, true);
                Log.Information($"Waveform JSON successfully created at: {waveformJsonPath}");
            }
            catch (Exception ex)
            {
                Log.Error($"Error creating waveform JSON: {ex.Message}");
            }
            finally
            {
                try { if (waveformJsonPathTemp != null) File.Delete(waveformJsonPathTemp); } catch { }
            }
        }

        /// <summary>
        /// Reduces raw 16-bit mono PCM to min/max pairs per waveform column, scaled to 8-bit.
        /// Kept out of the async method so the sample span can be reinterpreted in place.
        /// </summary>
        private static void AddPeaks(ReadOnlySpan<byte> pcmBytes, int samplesPerPixel, List<int> data)
        {
            ReadOnlySpan<short> samples = MemoryMarshal.Cast<byte, short>(pcmBytes);

            for (int i = 0; i < samples.Length; i += samplesPerPixel)
            {
                int end = Math.Min(samples.Length, i + samplesPerPixel);
                short min16 = short.MaxValue;
                short max16 = short.MinValue;
                for (int s = i; s < end; s++)
                {
                    short sample = samples[s];
                    if (sample < min16) min16 = sample;
                    if (sample > max16) max16 = sample;
                }
                // Scale 16-bit PCM to 8-bit range approximately -128..127
                int min8 = (int)Math.Round(min16 / 256.0);
                int max8 = (int)Math.Round(max16 / 256.0);
                // Clamp to [-128,127]
                min8 = Math.Max(-128, Math.Min(127, min8));
                max8 = Math.Max(-128, Math.Min(127, max8));
                data.Add(min8);
                data.Add(max8);
            }
        }

        public static async Task<TimeSpan> GetVideoDurationAsync(string videoFilePath)
        {
            try
            {
                return await FFmpegService.GetVideoDuration(videoFilePath);
            }
            catch (Exception ex)
            {
                Log.Error($"Error getting video duration: {ex.Message}");
                return TimeSpan.Zero; // Return zero duration in case of error
            }
        }

        public static async Task DeleteContent(string filePath, Content.ContentType type, bool sendToFrontend = true)
        {
            try
            {
                // Validate the file path
                if (string.IsNullOrWhiteSpace(filePath))
                {
                    Log.Warning("DeleteClip called with an invalid file path.");
                    return;
                }

                // Normalize the file path
                string normalizedFilePath = PathUtils.Normalize(Path.GetFullPath(filePath));

                // Metadata is user-writable cache data and must not authorize deletion.
                // Restrict the destructive operation to the configured folder for the
                // declared content type, even if a metadata FilePath was tampered with.
                string expectedRoot = FolderNames.GetVideoFolderPath(Settings.Instance.ContentFolder, type);
                if (!IsPathWithinDirectory(normalizedFilePath, expectedRoot))
                {
                    Log.Error("Refusing to delete file outside the {ContentType} content root: {FilePath}", type, normalizedFilePath);
                    if (sendToFrontend)
                    {
                        await MessageService.ShowModal("Delete failed", "ScreenLoop refused to delete a file outside its media folder.", "error");
                    }
                    return;
                }

                // Ensure the video file exists before attempting deletion.
                // GetDirectoryName hands back platform separators, so normalize again to keep
                // the folder comparison below in this app's forward-slash convention.
                string? videoDirectory = PathUtils.NormalizeOrNull(Path.GetDirectoryName(normalizedFilePath));
                if (File.Exists(normalizedFilePath))
                {
                    int maxRetries = 3;
                    for (int i = 0; i < maxRetries; i++)
                    {
                        try
                        {
                            File.Delete(normalizedFilePath);
                            Log.Information($"Video file deleted: {normalizedFilePath}");
                            break;
                        }
                        catch (IOException)
                        {
                            if (i == maxRetries - 1) throw; // Re-throw on last attempt
                            Log.Warning($"File is locked, retrying deletion in 500ms... (Attempt {i + 1}/{maxRetries})");
                            await Task.Delay(500);
                        }
                    }

                    // Clean up empty game folder if it exists
                    if (!string.IsNullOrEmpty(videoDirectory) && Directory.Exists(videoDirectory))
                    {
                        string gameFolder = videoDirectory;
                        try
                        {
                            // Only delete if the folder is empty and is a game subfolder (not the
                            // root video type folder). Both sides are built with PathUtils so the
                            // separators match — Path.Combine would splice in a backslash here and
                            // the comparison could never succeed.
                            string contentRoot = Settings.Instance.ContentFolder;
                            string[] rootFolders = { FolderNames.Sessions, FolderNames.Buffers, FolderNames.Clips, FolderNames.Highlights };
                            bool isGameSubfolder = rootFolders.Any(rf =>
                                gameFolder.StartsWith(PathUtils.Combine(contentRoot, rf) + "/", StringComparison.OrdinalIgnoreCase));

                            if (isGameSubfolder && !Directory.EnumerateFileSystemEntries(gameFolder).Any())
                            {
                                Directory.Delete(gameFolder);
                                Log.Information($"Deleted empty game folder: {gameFolder}");
                            }
                        }
                        catch (Exception ex)
                        {
                            Log.Warning($"Failed to clean up empty game folder: {ex.Message}");
                        }
                    }
                }
                else
                {
                    Log.Warning($"Video file not found (already deleted?): {normalizedFilePath}");
                }

                // Extract the content file name without extension
                string contentFileName = Path.GetFileNameWithoutExtension(normalizedFilePath);

                // Construct the metadata file path
                string metadataFolderPath = FolderNames.GetMetadataFolderPath(type);
                string metadataFilePath = PathUtils.Combine(metadataFolderPath, $"{contentFileName}.json");

                // Delete the metadata file if it exists
                if (File.Exists(metadataFilePath))
                {
                    File.Delete(metadataFilePath);
                    Log.Information($"Metadata file deleted: {metadataFilePath}");
                }
                else
                {
                    Log.Warning($"Metadata file not found: {metadataFilePath}");
                }

                // Construct the thumbnail file path
                string thumbnailsFolderPath = FolderNames.GetThumbnailsFolderPath(type);
                string thumbnailFilePath = PathUtils.Combine(thumbnailsFolderPath, $"{contentFileName}.jpeg");

                // Delete the thumbnail file if it exists
                if (File.Exists(thumbnailFilePath))
                {
                    File.Delete(thumbnailFilePath);
                    Log.Information($"Thumbnail file deleted: {thumbnailFilePath}");
                }
                else
                {
                    Log.Warning($"Thumbnail file not found: {thumbnailFilePath}");
                }

                // Construct the waveform JSON path
                string waveformFolderPath = FolderNames.GetWaveformsFolderPath(type);
                string waveformFilePath = PathUtils.Combine(waveformFolderPath, $"{contentFileName}.peaks.json");

                // Delete the waveform file if it exists
                if (File.Exists(waveformFilePath))
                {
                    File.Delete(waveformFilePath);
                    Log.Information($"Waveform file deleted: {waveformFilePath}");
                }
                else
                {
                    Log.Warning($"Waveform file not found: {waveformFilePath}");
                }
            }
            catch (Exception ex)
            {
                Log.Error(ex, "Error while deleting {FilePath}", filePath);
                if (sendToFrontend)
                {
                    await MessageService.ShowModal("Delete failed", $"The video could not be deleted: {ex.Message}", "error");
                }
            }
            finally
            {
                // Callers that delete in bulk reload once when they are done: a reload reads
                // every metadata file again.
                if (sendToFrontend)
                {
                    await SettingsService.LoadContentFromFolderIntoState();
                }
            }
        }

        private static bool IsPathWithinDirectory(string candidatePath, string directoryPath)
        {
            try
            {
                string candidate = Path.GetFullPath(candidatePath);
                string directory = Path.GetFullPath(directoryPath)
                    .TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;

                return candidate.StartsWith(directory, StringComparison.OrdinalIgnoreCase);
            }
            catch
            {
                return false;
            }
        }

        public static async Task ToggleFavorite(JsonElement message)
        {
            if (!message.TryGetProperty("FileName", out JsonElement fileNameElement) ||
                !message.TryGetProperty("ContentType", out JsonElement contentTypeElement) ||
                !message.TryGetProperty("IsFavorite", out JsonElement isFavoriteElement))
            {
                Log.Error("ToggleFavorite missing FileName, ContentType, or IsFavorite.");
                return;
            }

            string fileName = fileNameElement.GetString() ?? string.Empty;
            string contentTypeStr = contentTypeElement.GetString() ?? string.Empty;

            if (!Enum.TryParse(contentTypeStr, true, out Content.ContentType contentType))
            {
                Log.Error($"Invalid ContentType provided for favorite toggle: {contentTypeStr}");
                return;
            }

            string metadataFilePath = PathUtils.Combine(FolderNames.GetMetadataFolderPath(contentType), $"{fileName}.json");
            var updated = await UpdateMetadataFile(metadataFilePath, c => c.IsFavorite = isFavoriteElement.GetBoolean());
            if (updated == null)
            {
                return;
            }

            var contentItem = AppState.Instance.Content.FirstOrDefault(c => c.FileName == fileName && c.Type == contentType);
            if (contentItem != null)
            {
                contentItem.IsFavorite = updated.IsFavorite;
            }

            await MessageService.SendStateToFrontend("Updated favorite");
            Log.Information($"Favorite set to {updated.IsFavorite} for {fileName}");
        }

        public static (string displaySize, long sizeKb) GetFileSize(string filePath)
        {
            try
            {
                var fileInfo = new FileInfo(filePath);
                long fileSizeInKb = fileInfo.Length / 1024;
                double fileSizeInMb = fileInfo.Length / (1024.0 * 1024.0);

                if (fileSizeInMb > 1000)
                {
                    double fileSizeInGb = fileSizeInMb / 1024.0;
                    return ($"{fileSizeInGb:F2} GB", fileSizeInKb);
                }
                else
                {
                    return ($"{fileSizeInMb:F2} MB", fileSizeInKb);
                }
            }
            catch (Exception ex)
            {
                Log.Error($"Error getting file size: {ex.Message}");
                return ("Unknown", 0);
            }
        }

        public static async Task HandleAddBookmark(JsonElement message)
        {
            try
            {
                // Get required properties from the message
                if (message.TryGetProperty("FilePath", out JsonElement filePathElement) &&
                    message.TryGetProperty("Type", out JsonElement typeElement) &&
                    message.TryGetProperty("Time", out JsonElement timeElement) &&
                    message.TryGetProperty("ContentType", out JsonElement contentTypeElement) &&
                    message.TryGetProperty("Id", out JsonElement idElement))
                {
                    string? filePath = filePathElement.GetString();
                    string? bookmarkTypeStr = typeElement.GetString();
                    string? timeString = timeElement.GetString();
                    string? contentTypeStr = contentTypeElement.GetString();
                    int bookmarkId = idElement.GetInt32();

                    if (string.IsNullOrEmpty(filePath) || string.IsNullOrEmpty(timeString) || string.IsNullOrEmpty(contentTypeStr))
                    {
                        Log.Error("Required parameters are null or empty in AddBookmark message");
                        return;
                    }

                    // Parse bookmark type, default to Manual if not valid
                    BookmarkType bookmarkType = BookmarkType.Manual;
                    if (!string.IsNullOrEmpty(bookmarkTypeStr) && Enum.TryParse<BookmarkType>(bookmarkTypeStr, out var parsedType))
                    {
                        bookmarkType = parsedType;
                    }

                    // Determine content type from the provided value
                    if (!Enum.TryParse<Content.ContentType>(contentTypeStr, out Content.ContentType contentType))
                    {
                        Log.Error($"Invalid content type: {contentTypeStr}");
                        return;
                    }

                    // Get metadata file path
                    string contentFileName = Path.GetFileNameWithoutExtension(filePath);
                    string metadataFolderPath = FolderNames.GetMetadataFolderPath(contentType);
                    string metadataFilePath = PathUtils.Combine(metadataFolderPath, $"{contentFileName}.json");

                    // Create a new bookmark
                    if (!TimeSpan.TryParse(timeString, CultureInfo.InvariantCulture, out TimeSpan bookmarkTime))
                    {
                        Log.Error($"Invalid bookmark time '{timeString}' in AddBookmark message");
                        return;
                    }

                    var bookmark = new Bookmark
                    {
                        Id = bookmarkId,
                        Type = bookmarkType,
                        Time = bookmarkTime
                    };

                    // Update the metadata file
                    var content = await UpdateMetadataFile(metadataFilePath, c =>
                    {
                        if (c.Bookmarks == null)
                        {
                            c.Bookmarks = [];
                        }
                        c.Bookmarks.Add(bookmark);
                    });

                    if (content == null)
                    {
                        return;
                    }

                    // Update the bookmark in the in-memory content collection
                    var contentItem = AppState.Instance.Content.FirstOrDefault(c =>
                        c.FilePath == filePath &&
                        c.Type.ToString() == contentTypeStr);

                    if (contentItem == null)
                    {
                        Log.Error($"Content item not found for {filePath} and {contentTypeStr}");
                        return;
                    }

                    contentItem.Bookmarks.Add(bookmark);

                    await MessageService.SendStateToFrontend("Added bookmark");
                    Log.Information($"Added bookmark of type {bookmarkType} at {timeString} to {metadataFilePath}");
                }
                else
                {
                    Log.Error("Required properties missing in AddBookmark message.");
                }
            }
            catch (Exception ex)
            {
                Log.Error($"Error handling AddBookmark: {ex.Message}");
            }
        }

        public static async Task HandleDeleteBookmark(JsonElement message)
        {
            try
            {
                // Get required properties from the message
                if (message.TryGetProperty("FilePath", out JsonElement filePathElement) &&
                    message.TryGetProperty("ContentType", out JsonElement contentTypeElement) &&
                    message.TryGetProperty("Id", out JsonElement idElement))
                {
                    string? filePath = filePathElement.GetString();
                    string? contentTypeStr = contentTypeElement.GetString();
                    int bookmarkId = idElement.GetInt32();

                    if (string.IsNullOrEmpty(filePath) || string.IsNullOrEmpty(contentTypeStr))
                    {
                        Log.Error("Required parameters are null or empty in DeleteBookmark message");
                        return;
                    }

                    // Determine content type from the provided value
                    if (!Enum.TryParse<Content.ContentType>(contentTypeStr, out Content.ContentType contentType))
                    {
                        Log.Error($"Invalid content type: {contentTypeStr}");
                        return;
                    }

                    // Get metadata file path
                    string contentFileName = Path.GetFileNameWithoutExtension(filePath);
                    string metadataFolderPath = FolderNames.GetMetadataFolderPath(contentType);
                    string metadataFilePath = PathUtils.Combine(metadataFolderPath, $"{contentFileName}.json");

                    // Update the metadata file
                    var content = await UpdateMetadataFile(metadataFilePath, c =>
                    {
                        if (c.Bookmarks != null)
                        {
                            c.Bookmarks = c.Bookmarks.Where(b => b.Id != bookmarkId).ToList();
                        }
                    });

                    if (content == null)
                    {
                        return;
                    }

                    // Update the bookmark in the in-memory content collection
                    var contentItem = AppState.Instance.Content.FirstOrDefault(c =>
                        c.FilePath == filePath &&
                        c.Type.ToString() == contentTypeStr);

                    if (contentItem != null && contentItem.Bookmarks != null)
                    {
                        contentItem.Bookmarks = contentItem.Bookmarks.Where(b => b.Id != bookmarkId).ToList();
                    }

                    await MessageService.SendStateToFrontend("Deleted bookmark");
                    Log.Information($"Deleted bookmark with id {bookmarkId} from {metadataFilePath}");
                }
                else
                {
                    Log.Error("Required properties missing in DeleteBookmark message.");
                }
            }
            catch (Exception ex)
            {
                Log.Error($"Error handling DeleteBookmark: {ex.Message}");
            }
        }

        public static async Task HandleRenameContent(JsonElement message)
        {
            try
            {
                Log.Information($"Handling RenameContent with message: {message}");

                // Extract FileName, ContentType, and NewName from the message
                if (message.TryGetProperty("FileName", out JsonElement fileNameElement) &&
                    message.TryGetProperty("ContentType", out JsonElement contentTypeElement) &&
                    message.TryGetProperty("Title", out JsonElement titleElement))
                {
                    string fileName = fileNameElement.GetString()!;
                    string contentTypeStr = contentTypeElement.GetString()!;
                    string newTitle = titleElement.GetString()!;

                    // Parse the content type
                    if (!Enum.TryParse(contentTypeStr, true, out Content.ContentType contentType))
                    {
                        Log.Error($"Invalid ContentType provided: {contentTypeStr}");
                        return;
                    }

                    // Construct metadata file path
                    string metadataFolderPath = FolderNames.GetMetadataFolderPath(contentType);
                    string metadataFilePath = Path.Combine(metadataFolderPath, $"{fileName}.json");

                    // Update the metadata file
                    var content = await UpdateMetadataFile(metadataFilePath, c =>
                    {
                        c.Title = newTitle;
                    });

                    if (content == null)
                    {
                        return;
                    }

                    Log.Information($"Updated title for {fileName} to '{newTitle}' in metadata file: {metadataFilePath}");

                    var contentItem = AppState.Instance.Content.FirstOrDefault(c => c.FileName == fileName && c.Type == contentType);
                    if (contentItem != null)
                    {
                        contentItem.Title = newTitle;
                    }

                    await MessageService.SendStateToFrontend("Renamed content");
                }
                else
                {
                    Log.Error("FileName, ContentType, or Title property not found in RenameContent message.");
                }
            }
            catch (Exception ex)
            {
                Log.Error($"Error handling RenameContent: {ex.Message}");
            }
        }
    }
}
