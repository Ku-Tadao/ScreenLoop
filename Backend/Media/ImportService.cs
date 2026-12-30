using ScreenLoop.Backend.App;
using ScreenLoop.Backend.Core.Models;
using ScreenLoop.Backend.Services;
using ScreenLoop.Backend.Shared;
using ScreenLoop.Backend.Utils;
using ScreenLoop.Backend.Windows.Storage;
using Serilog;
using System.Text.Json;

namespace ScreenLoop.Backend.Media
{
    public static class ImportService
    {
        private static int _activeImports;
        public static bool IsBusy => Volatile.Read(ref _activeImports) != 0;

        public static async Task HandleImportFile(JsonElement parameters)
        {
            int importId = Guid.NewGuid().GetHashCode();

            try
            {
                // Extract sectionId and determine content type
                if (!parameters.TryGetProperty("sectionId", out JsonElement sectionIdElement))
                {
                    Log.Error("sectionId not found in ImportFile parameters");
                    await MessageService.ShowModal("Import Error", "Missing section ID parameter", "error");
                    return;
                }

                string sectionId = sectionIdElement.GetString()!;
                Content.ContentType contentType;

                switch (sectionId)
                {
                    case "sessions":
                        contentType = Content.ContentType.Session;
                        break;
                    case "replayBuffer":
                        contentType = Content.ContentType.Buffer;
                        break;
                    default:
                        Log.Error($"Invalid sectionId: {sectionId}");
                        await MessageService.ShowModal("Import Error", $"Invalid section ID: {sectionId}", "error");
                        return;
                }

                // Open file dialog on dedicated STA thread to avoid reentrancy issues with WebView2
                string[]? selectedFiles = null;

                // Run continuations asynchronously so the rest of the import does not
                // resume inline on the short-lived STA dialog thread.
                var tcs = new TaskCompletionSource<string[]?>(TaskCreationOptions.RunContinuationsAsynchronously);

                var staThread = new Thread(() =>
                {
                    try
                    {
                        using var openFileDialog = new OpenFileDialog
                        {
                            Filter = "MP4 Video Files (*.mp4)|*.mp4",
                            Title = "Import MP4 Video Files",
                            CheckFileExists = true,
                            CheckPathExists = true,
                            Multiselect = true,
                            RestoreDirectory = true
                        };

                        if (openFileDialog.ShowDialog() == DialogResult.OK)
                        {
                            tcs.SetResult(openFileDialog.FileNames);
                        }
                        else
                        {
                            tcs.SetResult(null);
                        }
                    }
                    catch (Exception ex)
                    {
                        tcs.SetException(ex);
                    }
                });

                staThread.IsBackground = true;
                staThread.SetApartmentState(ApartmentState.STA);
                staThread.Start();

                selectedFiles = await tcs.Task;

                if (selectedFiles == null || selectedFiles.Length == 0)
                {
                    Log.Information("Import cancelled by user or no files selected");
                    return;
                }

                Log.Information($"Starting import of {selectedFiles.Length} file(s) to {contentType}");

                // Check if import would exceed storage limit
                bool shouldProceed = await StorageWarningService.CheckImportStorageLimit(selectedFiles, contentType);
                if (!shouldProceed)
                {
                    // Warning was sent to frontend, waiting for user confirmation
                    return;
                }

                // Proceed with import
                await ExecuteImport(selectedFiles, contentType);
            }
            catch (Exception ex)
            {
                Log.Error($"Error during import process: {ex.Message}");

                // Send error progress update for the entire import process
                await MessageService.SendFrontendMessage("ImportProgress", new
                {
                    id = importId,
                    progress = 0,
                    fileName = "Import Failed",
                    totalFiles = 0,
                    currentFileIndex = 0,
                    status = "error",
                    message = $"Import process failed: {ex.Message}"
                });

                await MessageService.ShowModal("Import Error", $"An error occurred during import: {ex.Message}", "error");
            }
        }

        /// <summary>
        /// Executes the actual import of files
        /// </summary>
        public static async Task ExecuteImport(string[] selectedFiles, Content.ContentType contentType)
        {
            Interlocked.Increment(ref _activeImports);
            try
            {
                await ImportFiles(selectedFiles, contentType);
            }
            finally
            {
                Interlocked.Decrement(ref _activeImports);
            }
        }

        private static async Task ImportFiles(string[] selectedFiles, Content.ContentType contentType)
        {
            int importId = Guid.NewGuid().GetHashCode();

            // Base content folder
            string contentFolder = Settings.Instance.ContentFolder;
            string baseTypeFolder = PathUtils.Combine(contentFolder, FolderNames.GetVideoFolderName(contentType));

            int importedCount = 0;
            var failures = new List<string>();

            for (int i = 0; i < selectedFiles.Length; i++)
            {
                string sourceFile = selectedFiles[i];
                string originalFileName = Path.GetFileNameWithoutExtension(sourceFile);
                string fileExtension = Path.GetExtension(sourceFile);
                string? targetFilePath = null;
                string? partialFilePath = null;

                // filePercent is how far this file is; the message carries the total over all files.
                Task SendProgress(double filePercent) => MessageService.SendFrontendMessage("ImportProgress", new
                {
                    id = importId,
                    progress = (i * 100 + filePercent) / selectedFiles.Length,
                    fileName = originalFileName,
                    totalFiles = selectedFiles.Length,
                    currentFileIndex = i + 1,
                    status = "importing"
                });

                // Validate file extension is MP4
                if (!fileExtension.Equals(".mp4", StringComparison.OrdinalIgnoreCase))
                {
                    failures.Add($"{originalFileName}: only MP4 files are allowed");
                    Log.Error($"Skipping {originalFileName}: Only MP4 files are allowed");
                    continue;
                }

                try
                {
                    if (await FFmpegService.GetVideoDuration(sourceFile, maxRetries: 1) == TimeSpan.Zero)
                        throw new InvalidDataException("the file is damaged");

                    // Create target directory with game subfolder
                    string targetFolder = PathUtils.Combine(baseTypeFolder, "Unknown");
                    Directory.CreateDirectory(targetFolder);

                    // Send initial progress for current file
                    await SendProgress(0);

                    // Generate unique filename with timestamp
                    string timestamp = DateTime.Now.ToString("yyyy-MM-dd_HH-mm-ss");
                    string targetFileName = $"{timestamp}_{originalFileName}{fileExtension}";
                    targetFilePath = PathUtils.Combine(targetFolder, targetFileName);

                    // Ensure unique filename if file already exists
                    int counter = 1;
                    while (File.Exists(targetFilePath))
                    {
                        targetFileName = $"{timestamp}_{originalFileName}_{counter}{fileExtension}";
                        targetFilePath = PathUtils.Combine(targetFolder, targetFileName);
                        counter++;
                    }

                    Log.Information($"Importing {originalFileName} to {targetFilePath}");

                    // Copy under another name, so closing ScreenLoop halfway does not leave a broken
                    // video in the library. A read-only source would give a copy that can't be deleted.
                    partialFilePath = targetFilePath + ".partial";
                    File.Copy(sourceFile, partialFilePath);
                    File.SetAttributes(partialFilePath, FileAttributes.Normal);
                    File.Move(partialFilePath, targetFilePath);

                    // Extract recording date from file
                    DateTime recordingDate = File.GetCreationTime(sourceFile);

                    List<string>? audioTrackNames = await ContentService.ReadAudioTrackNames(sourceFile);

                    // Send progress after file copy
                    await SendProgress(25);

                    // Create metadata file with detected game name and date
                    bool metadataSaved = await ContentService.CreateMetadataFile(targetFilePath, contentType, "Unknown", null, originalFileName.Replace("_", " "), recordingDate != DateTime.MinValue ? recordingDate : null, isImported: true, audioTrackNames: audioTrackNames);
                    if (!metadataSaved) throw new IOException("its details could not be saved");

                    // Ensure file is fully written to disk/network before thumbnail generation
                    await GeneralUtils.EnsureFileReady(targetFilePath);

                    // Send progress after metadata creation
                    await SendProgress(50);

                    await ContentService.CreateThumbnailAndWaveform(targetFilePath, contentType);

                    importedCount++;
                    Log.Information($"Successfully imported {originalFileName}");
                }
                catch (Exception ex)
                {
                    failures.Add($"{originalFileName}: {ex.Message}");
                    Log.Error(ex, $"Failed to import {originalFileName}");

                    if (targetFilePath != null)
                    {
                        try
                        {
                            if (partialFilePath != null) File.Delete(partialFilePath);
                            await ContentService.DeleteContent(targetFilePath, contentType, sendToFrontend: false);
                        }
                        catch (Exception cleanupEx)
                        {
                            Log.Warning(cleanupEx, "Failed to clean up partial import {FilePath}", targetFilePath);
                        }
                    }

                    // Send error progress update
                    await MessageService.SendFrontendMessage("ImportProgress", new
                    {
                        id = importId,
                        progress = (i + 1) * 100.0 / selectedFiles.Length,
                        fileName = originalFileName,
                        totalFiles = selectedFiles.Length,
                        currentFileIndex = i + 1,
                        status = "error",
                        message = $"Failed to import: {ex.Message}"
                    });
                }
            }

            // Send final progress update
            await MessageService.SendFrontendMessage("ImportProgress", new
            {
                id = importId,
                progress = 100,
                fileName = importedCount > 0 ? "Finished" : "Failed",
                totalFiles = selectedFiles.Length,
                currentFileIndex = selectedFiles.Length,
                status = importedCount > 0 ? "done" : "error",
                // It replaces the error of the file itself, so it has to say what went wrong.
                message = string.Join("; ", failures.Take(3).Prepend($"Completed: {importedCount} successful, {failures.Count} failed"))
            });

            // Reload content list to include newly imported files
            await SettingsService.LoadContentFromFolderIntoState();

            // No need for completion modal since progress cards show completion status
            Log.Information($"Import process completed: {importedCount} successful, {failures.Count} failed");
        }
    }
}
