using Serilog;
using ScreenLoop.Backend.Core.Models;
using ScreenLoop.Backend.Services;
using ScreenLoop.Backend.Shared;
using ScreenLoop.Backend.App;

namespace ScreenLoop.Backend.Media
{
    internal static class CompressionService
    {
        private static readonly HashSet<string> _inProgress = new(StringComparer.OrdinalIgnoreCase);

        public static bool IsBusy { get { lock (_inProgress) return _inProgress.Count > 0; } }

        public static async Task CompressVideo(string filePath)
        {
            // Two runs on one file would write the same temporary file, and the first to finish
            // could replace the original with the other's half-written output.
            lock (_inProgress)
            {
                if (!_inProgress.Add(filePath))
                {
                    Log.Warning($"Already compressing: {filePath}");
                    return;
                }
            }

            try
            {
                await CompressVideoCore(filePath);
            }
            finally
            {
                lock (_inProgress) _inProgress.Remove(filePath);
            }
        }

        private static async Task CompressVideoCore(string filePath)
        {
            int processId = Guid.NewGuid().GetHashCode();
            string? tempOutputPath = null;

            try
            {
                if (!File.Exists(filePath))
                {
                    Log.Error($"File not found for compression: {filePath}");
                    await MessageService.SendFrontendMessage("CompressionProgress", new { filePath, progress = -1, status = "error", message = "The video file no longer exists" });
                    return;
                }

                Content? originalContent = AppState.Instance.Content.FirstOrDefault(c => c.FilePath == filePath);
                if (originalContent == null)
                {
                    Log.Error($"Content not found in metadata for file: {filePath}");
                    await MessageService.SendFrontendMessage("CompressionProgress", new { filePath, progress = -1, status = "error", message = "Content not found in metadata" });
                    return;
                }

                long originalSize = new FileInfo(filePath).Length;
                string directory = PathUtils.Normalize(Path.GetDirectoryName(filePath)!);
                string fileName = Path.GetFileNameWithoutExtension(filePath);
                string extension = Path.GetExtension(filePath);
                // Not ".mp4": after a crash the library would pick up the half-written file.
                tempOutputPath = PathUtils.Combine(directory, $"{fileName}_compressed.partial");

                TimeSpan durationTs = await FFmpegService.GetVideoDuration(filePath);
                double? duration = durationTs.TotalSeconds > 0 ? durationTs.TotalSeconds : null;

                Log.Information($"Starting compression for: {filePath} (Original size: {originalSize / 1024 / 1024}MB)");
                await MessageService.SendFrontendMessage("CompressionProgress", new { filePath, progress = 0, status = "compressing" });

                string videoCodecArgs = EncodingArgs.GetVideoCodecArgs(Settings.Instance, ScreenLoop.Backend.Utils.GeneralUtils.DetectGpuVendor());

                string scaleFilter = EncodingArgs.GetScaleFilter(Settings.Instance.ClipResolution);
                string videoFilterArgs = string.IsNullOrWhiteSpace(scaleFilter) ? "" : $"-vf {scaleFilter} ";
                string audioCodecArgs = EncodingArgs.GetAudioCodecArgs(Settings.Instance);
                string titleArgs = EncodingArgs.GetTrackTitleArgs(originalContent.AudioTrackNames ?? []);
                string arguments = $"-y -i \"{filePath}\" -map 0:v:0 -map 0:a? {videoFilterArgs}{videoCodecArgs} {audioCodecArgs} {titleArgs}-movflags +faststart -f mp4 \"{tempOutputPath}\"";

                int lastPercent = 0;
                await FFmpegService.RunWithProgress(processId, arguments, duration, (progress) =>
                {
                    int percent = Math.Clamp((int)(progress * 100), 0, 100);
                    if (percent == lastPercent) return;
                    lastPercent = percent;
                    _ = MessageService.SendFrontendMessage("CompressionProgress", new { filePath, progress = percent, status = "compressing" });
                });

                if (!File.Exists(tempOutputPath))
                {
                    Log.Error($"Compression failed for: {filePath}");
                    await MessageService.SendFrontendMessage("CompressionProgress", new { filePath, progress = -1, status = "error", message = "Compression failed" });
                    return;
                }

                long compressedSize = new FileInfo(tempOutputPath).Length;
                Log.Information($"Compression complete. Original: {originalSize / 1024 / 1024}MB, Compressed: {compressedSize / 1024 / 1024}MB");

                if (compressedSize >= originalSize)
                {
                    Log.Information($"Compressed file is not smaller than original, keeping original");
                    File.Delete(tempOutputPath);
                    await MessageService.SendFrontendMessage("CompressionProgress", new { filePath, progress = 100, status = "skipped", message = "Compressed file was not smaller" });
                    return;
                }

                // FFmpeg reports success even when a damaged source made it stop early.
                TimeSpan compressedDuration = await FFmpegService.GetVideoDuration(tempOutputPath);
                if (compressedDuration < durationTs - TimeSpan.FromSeconds(2))
                {
                    Log.Error($"Compressed file is incomplete ({compressedDuration} of {durationTs}), keeping original: {filePath}");
                    await MessageService.SendFrontendMessage("CompressionProgress", new { filePath, progress = -1, status = "error", message = "The compressed video was incomplete, so the original was kept" });
                    return;
                }

                // Again, because the user may have marked it as a favorite during the encode.
                originalContent = AppState.Instance.Content.FirstOrDefault(c => c.FilePath == filePath) ?? originalContent;
                Content.ContentType contentType = originalContent.Type;
                string finalPath = GetAvailableOutputPath(directory, fileName, extension);
                File.Move(tempOutputPath, finalPath);
                Log.Information($"Saved compressed file as: {finalPath}");

                bool metadataSaved = await ContentService.CreateMetadataFile(finalPath, contentType, originalContent.Game ?? "Unknown", originalContent.Bookmarks, originalContent.Title, originalContent.CreatedAt, originalContent.IgdbId, isImported: originalContent.IsImported, audioTrackNames: originalContent.AudioTrackNames, isFavorite: originalContent.IsFavorite);
                if (!metadataSaved)
                {
                    // The library would not show the new file, and must not lose the original for it.
                    File.Delete(finalPath);
                    throw new IOException("The details of the compressed video could not be saved, so the original was kept");
                }
                await ContentService.CreateThumbnail(finalPath, contentType);
                await ContentService.CreateWaveformFile(finalPath, contentType);

                // An unknown source duration means the check above could not prove the copy complete.
                if (Settings.Instance.RemoveOriginalAfterCompression && durationTs > TimeSpan.Zero)
                {
                    await Task.Delay(500);
                    await ContentService.DeleteContent(filePath, contentType, false);
                }
                await MessageService.SendFrontendMessage("CompressionProgress", new { filePath, progress = 100, status = "done" });
                await SettingsService.LoadContentFromFolderIntoState();
            }
            catch (Exception ex)
            {
                Log.Error(ex, $"Error compressing video: {filePath}");

                await MessageService.SendFrontendMessage("CompressionProgress", new { filePath, progress = -1, status = "error", message = ex.Message });
            }
            finally
            {
                if (!string.IsNullOrEmpty(tempOutputPath) && File.Exists(tempOutputPath))
                {
                    try
                    {
                        File.Delete(tempOutputPath);
                    }
                    catch (Exception cleanupEx)
                    {
                        Log.Warning(cleanupEx, "Failed to clean up compression temp file {FilePath}", tempOutputPath);
                    }
                }
            }
        }

        private static string GetAvailableOutputPath(string directory, string fileName, string extension)
        {
            string outputPath = PathUtils.Combine(directory, $"{fileName}_compressed{extension}");
            int suffix = 1;
            while (File.Exists(outputPath))
            {
                outputPath = PathUtils.Combine(directory, $"{fileName}_compressed_{suffix}{extension}");
                suffix++;
            }
            return outputPath;
        }
    }
}
