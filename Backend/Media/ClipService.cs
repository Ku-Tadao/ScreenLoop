using System.Diagnostics;
using System.Globalization;
using System.Text.Json;
using ScreenLoop.Backend.App;
using ScreenLoop.Backend.Core.Models;
using ScreenLoop.Backend.Services;
using ScreenLoop.Backend.Shared;
using ScreenLoop.Backend.Windows.Storage;
using Serilog;
using static ScreenLoop.Backend.Utils.GeneralUtils;

namespace ScreenLoop.Backend.Media
{
    public static class ClipService
    {
        private static readonly object ProcessLock = new object();
        private static int ActiveClipJobCount;
        public static bool IsBusy => Volatile.Read(ref ActiveClipJobCount) != 0;
        private static int? ActiveClipId;
        private static Process? ActiveFFmpegProcess;
        private static volatile bool ClipCancelled;

        public static async Task CreateClips(List<Segment> segments, int? maxSizeMb = null)
        {
            if (Interlocked.Exchange(ref ActiveClipJobCount, 1) == 1)
            {
                Log.Warning("CreateClip ignored because another clip job is already running.");
                await MessageService.ShowModal(
                    "Clip already running",
                    "ScreenLoop is already creating a clip. Wait for it to finish before starting another one.",
                    "info");
                return;
            }

            int id = Guid.NewGuid().GetHashCode();
            lock (ProcessLock)
            {
                ActiveClipId = id;
                ClipCancelled = false;
            }

            List<string> tempClipFiles = new List<string>();
            string? concatFilePath = null;
            string? stagedClipPath = null;
            string? publishedClipPath = null;

            try
            {
                await MessageService.SendFrontendMessage("ClipProgress", new { id, progress = 0, segments });
                string videoFolder = Settings.Instance.ContentFolder;

                if (segments == null || !segments.Any())
                {
                    Log.Error("No segments provided.");
                    await MessageService.SendFrontendMessage("ClipProgress", new { id, progress = -1, segments, error = "No segments provided" });
                    return;
                }

                if (segments.Any(segment =>
                    !double.IsFinite(segment.StartTime) ||
                    !double.IsFinite(segment.EndTime) ||
                    segment.StartTime < 0 ||
                    segment.EndTime <= segment.StartTime))
                {
                    Log.Error("One or more clip segments have invalid time bounds.");
                    await MessageService.SendFrontendMessage("ClipProgress", new { id, progress = -1, segments, error = "Invalid clip segment" });
                    return;
                }

                double totalDuration = segments.Sum(s => s.EndTime - s.StartTime);
                if (!double.IsFinite(totalDuration) || totalDuration <= 0)
                {
                    Log.Error("Total clip duration is zero or negative.");
                    await MessageService.SendFrontendMessage("ClipProgress", new { id, progress = -1, segments, error = "Invalid clip duration" });
                    return;
                }

                if (maxSizeMb is < 1)
                    throw new ArgumentException("Enter a whole number of MB greater than zero.");

                // Use game from first segment for the output folder
                var firstSegment = segments.FirstOrDefault();
                string outputGameFolder = StorageService.SanitizeGameNameForFolder(firstSegment?.Game ?? "Unknown");
                string outputFolder = PathUtils.Combine(videoFolder, FolderNames.Clips, outputGameFolder);
                Directory.CreateDirectory(outputFolder);

                if (!FFmpegService.FFmpegExists())
                {
                    Log.Error($"FFmpeg executable not found at path: {FFmpegService.GetFFmpegPath()}");
                    await MessageService.SendFrontendMessage("ClipProgress", new { id, progress = -1, segments, error = "FFmpeg not found" });
                    return;
                }

                // Read per-segment audio track names and build union layout.
                // Volume overrides count as well as mutes: without the source track names,
                // ExtractClip cannot build the per-track filter and would silently drop them.
                var settings = Settings.Instance;
                bool keepSeparateAudioTracks = settings.ClipKeepSeparateAudioTracks;
                bool anySegmentHasAudioOverrides = segments.Any(s =>
                    (s.MutedAudioTracks != null && s.MutedAudioTracks.Count > 0) ||
                    (s.AudioTrackVolumes != null && s.AudioTrackVolumes.Any(v => Math.Abs(v.Value - 1.0) > 0.001)));
                var perSegmentTrackNames = new List<List<string>?>();
                if (keepSeparateAudioTracks || anySegmentHasAudioOverrides)
                {
                    foreach (var seg in segments)
                        perSegmentTrackNames.Add(GetSourceAudioTrackNames(seg));
                }
                else
                {
                    perSegmentTrackNames.AddRange(Enumerable.Repeat<List<string>?>(null, segments.Count));
                }

                // Union of all track names across sources -- used to normalise every temp clip to the same stream layout
                List<string>? unionAudioLayout = keepSeparateAudioTracks
                    ? BuildUnionAudioLayout(perSegmentTrackNames)
                    : null;

                long? sizeLimitBytes = maxSizeMb * 1000000L;
                int audioTracks = unionAudioLayout?.Count ?? 1;
                // Allow room for MP4 headers and bitrate variance.
                double totalKbps = (sizeLimitBytes ?? 0) * 8.0 / totalDuration / 1000 * 0.97;
                int[] progressSteps = sizeLimitBytes.HasValue ? [0, 75, 87, 95] : [0, 95];
                int maxAttempts = progressSteps.Length - 1;
                for (int attempt = 0; attempt < maxAttempts; attempt++)
                {
                    int? videoKbps = null;
                    int? audioKbps = null;
                    if (sizeLimitBytes.HasValue)
                    {
                        (videoKbps, audioKbps) = EncodingArgs.GetClipBitrates(totalKbps, audioTracks, settings.ClipAudioQuality);
                        if (videoKbps < 100)
                            throw new InvalidOperationException($"The clip cannot fit in {maxSizeMb} MB. Shorten it or choose a larger limit.");
                    }

                    int progressStart = progressSteps[attempt];
                    int progressEnd = progressSteps[attempt + 1];
                    double processedDuration = 0;
                    int segmentIndex = 0;
                    foreach (var segment in segments)
                    {
                        // Use the actual file path from metadata when available, fall back to reconstructed path
                        string inputFilePath;
                        if (!string.IsNullOrEmpty(segment.FilePath) && File.Exists(segment.FilePath))
                        {
                            inputFilePath = segment.FilePath;
                        }
                        else
                        {
                            string inputGameFolder = StorageService.SanitizeGameNameForFolder(segment.Game);
                            var segmentType = Enum.Parse<Content.ContentType>(segment.Type);
                            string inputFolderName = FolderNames.GetVideoFolderName(segmentType);
                            inputFilePath = PathUtils.Combine(videoFolder, inputFolderName, inputGameFolder, $"{segment.FileName}.mp4");
                        }
                        if (!File.Exists(inputFilePath))
                        {
                            if (sizeLimitBytes.HasValue)
                                throw new FileNotFoundException($"Source file for {segment.FileName} is missing.");

                            Log.Information($"Input video file not found: {inputFilePath}");
                            segmentIndex++;
                            continue;
                        }

                        string tempFileName = PathUtils.Combine(Path.GetTempPath(), $"clip{Guid.NewGuid()}.mp4");
                        tempClipFiles.Add(tempFileName);
                        double clipDuration = segment.EndTime - segment.StartTime;

                        List<string>? segmentTrackNames = perSegmentTrackNames[segmentIndex];

                        await ExtractClip(id, inputFilePath, tempFileName, segment.StartTime, segment.EndTime, segmentTrackNames, segment.MutedAudioTracks, segment.AudioTrackVolumes, unionAudioLayout, videoKbps, audioKbps, progress =>
                        {
                            double clampedProgress = Math.Clamp(progress, 0, 1);
                            double currentProgress = progressStart + (processedDuration + clampedProgress * clipDuration) / totalDuration * (progressEnd - progressStart);
                            _ = MessageService.SendFrontendMessage("ClipProgress", new { id, progress = currentProgress, segments });
                        });

                        // Verify the temp file was created successfully
                        if (!File.Exists(tempFileName))
                        {
                            Log.Error($"Failed to create temp clip file: {tempFileName}");
                            throw new Exception($"Failed to extract clip from {segment.FileName}");
                        }

                        processedDuration += clipDuration;
                        segmentIndex++;
                    }

                    if (!tempClipFiles.Any())
                    {
                        Log.Error("No valid clips were extracted.");
                        await MessageService.SendFrontendMessage("ClipProgress", new { id, progress = -1, segments, error = "No valid clips were extracted" });
                        return;
                    }

                    await MessageService.SendFrontendMessage("ClipProgress", new { id, progress = progressEnd, segments });
                    if (tempClipFiles.Count == 1)
                    {
                        stagedClipPath = tempClipFiles[0];
                        tempClipFiles.Clear();
                    }
                    else
                    {
                        concatFilePath ??= PathUtils.Combine(Path.GetTempPath(), $"concat_list_{Guid.NewGuid()}.txt");
                        // The concat demuxer needs each entry quoted and terminated.
                        await File.WriteAllLinesAsync(concatFilePath, tempClipFiles.Select(f => $"file '{f.Replace("\\", "\\\\").Replace("'", "\\'")}'"));

                        stagedClipPath = PathUtils.Combine(Path.GetTempPath(), $"clip{Guid.NewGuid()}.mp4");
                        string concatArgs = "-c copy ";
                        if (unionAudioLayout != null)
                        {
                            // Re-encode multi-track audio to fix DTS misalignment between streams.
                            string audioBitrate = EncodingArgs.GetAudioBitrate(settings, audioKbps);
                            string metadataArgs = string.Join(" ", unionAudioLayout.Select((name, i) => $"-metadata:s:a:{i} title=\"{name}\""));
                            concatArgs = $"-map 0 -c:v copy -c:a aac -b:a {audioBitrate} {metadataArgs} ";
                        }

                        await RunClipEncode(id,
                            $"-y -f concat -safe 0 -i \"{concatFilePath}\" {concatArgs}-avoid_negative_ts make_zero -movflags +faststart \"{stagedClipPath}\"",
                            totalDuration, _ => { });
                    }

                    long actualSize = new FileInfo(stagedClipPath).Length;
                    if (!sizeLimitBytes.HasValue || actualSize <= sizeLimitBytes.Value)
                        break;

                    Log.Information("[Clip {ClipId}] Size attempt {Attempt}: {Size} bytes exceeds {Limit}", id, attempt + 1, actualSize, sizeLimitBytes.Value);
                    if (attempt + 1 == maxAttempts)
                        throw new InvalidOperationException($"The clip cannot fit in {maxSizeMb} MB. Shorten it or choose a larger limit.");

                    // If the encoder missed its target, use the measured size to lower the next budget.
                    totalKbps = Math.Min(totalKbps, videoKbps!.Value + (double)audioKbps!.Value * audioTracks)
                        * Math.Min(0.85, (double)sizeLimitBytes.Value / actualSize * 0.95);
                    SafeDelete(stagedClipPath);
                    stagedClipPath = null;
                    tempClipFiles.ForEach(SafeDelete);
                    tempClipFiles.Clear();
                }

                if (stagedClipPath == null)
                    throw new InvalidOperationException("Failed to create final clip file");

                string outputFileName = $"{DateTime.Now:yyyy-MM-dd_HH-mm-ss}.mp4";
                string outputFilePath = PathUtils.Combine(outputFolder, outputFileName);
                lock (ProcessLock)
                {
                    if (ClipCancelled)
                        throw new OperationCanceledException();

                    File.Move(stagedClipPath, outputFilePath);
                    publishedClipPath = outputFilePath;
                    ActiveClipId = null;
                }

                await EnsureFileReady(outputFilePath);
                _ = MessageService.SendFrontendMessage("ClipProgress", new { id, progress = 98, segments });

                await ContentService.CreateMetadataFile(outputFilePath, Content.ContentType.Clip, firstSegment?.Game!, null, firstSegment?.Title, igdbId: firstSegment?.IgdbId, audioTrackNames: unionAudioLayout, isFavorite: true);
                await ContentService.CreateThumbnail(outputFilePath, Content.ContentType.Clip);
                await ContentService.CreateWaveformFile(outputFilePath, Content.ContentType.Clip);

                _ = MessageService.SendFrontendMessage("ClipProgress", new { id, progress = 99, segments });

                await SettingsService.LoadContentFromFolderIntoState();
                await MessageService.SendFrontendMessage("ClipProgress", new { id, progress = 100, segments });
            }
            catch (Exception) when (ClipCancelled)
            {
                Log.Information("[Clip {ClipId}] Cancelled", id);
                await MessageService.SendFrontendMessage("ClipProgress", new { id, progress = 100, segments = Array.Empty<Segment>() });
            }
            catch (Exception ex)
            {
                Log.Error($"[Clip {id}] Error creating clip: {ex.Message}");
                Log.Error($"[Clip {id}] Stack trace: {ex.StackTrace}");

                // Clean up any partially created output file
                if (publishedClipPath != null)
                {
                    SafeDelete(publishedClipPath);
                }

                string cardError = ex.Message;
                if (ex is FFmpegException ffEx)
                {
                    var (shortMessage, _) = FFmpegErrors.Describe(ffEx.ExitCode);
                    cardError = shortMessage;
                    _ = MessageService.ShowModal(
                        "Clip creation failed",
                        FFmpegErrors.DescribeForUser(ffEx.ExitCode),
                        "error");
                }

                // Notify frontend of failure
                await MessageService.SendFrontendMessage("ClipProgress", new { id, progress = -1, segments, error = cardError });
            }
            finally
            {
                lock (ProcessLock)
                {
                    ActiveClipId = null;
                }
                if (stagedClipPath != null)
                    SafeDelete(stagedClipPath);

                // Always cleanup temp files
                tempClipFiles.ForEach(SafeDelete);
                if (!string.IsNullOrEmpty(concatFilePath))
                {
                    SafeDelete(concatFilePath);
                }
                Interlocked.Exchange(ref ActiveClipJobCount, 0);
            }
        }

        private static async Task ExtractClip(int clipId, string inputFilePath, string outputFilePath, double startTime, double endTime,
                            List<string>? audioTrackNames, List<int>? mutedAudioTracks, Dictionary<int, double>? audioTrackVolumes, List<string>? targetAudioLayout,
                            int? videoKbps, int? audioKbps, Action<double> progressCallback)
        {
            double duration = endTime - startTime;
            var settings = Settings.Instance;

            string videoCodecArgs = EncodingArgs.GetVideoCodecArgs(settings, DetectGpuVendor(), videoKbps);

            string fpsArg = settings.ClipFps > 0 ? $"-r {settings.ClipFps}" : "";

            // Build audio mapping, filter, and metadata based on per-segment muted tracks
            string mapArgs = "";
            string metadataArgs = "";
            string filterArgs = "";
            string extraInputArgs = "";

            if (targetAudioLayout != null && targetAudioLayout.Count > 0)
            {
                // Normalise output to the union layout so every temp clip has identical stream layout.
                // Silent (muted/missing) tracks use separate -f lavfi inputs so they are never mixed
                // with real decoded streams inside filter_complex -- mixing synthetic sources and real
                // streams in the same filtergraph causes a scheduler deadlock in FFmpeg.
                var filterParts = new List<string>();
                var mapParts = new List<string> { "-map 0:v:0" };
                var metaParts = new List<string>();
                var extraInputParts = new List<string>();
                int silenceInputIdx = 1; // lavfi inputs start at 1 (0 is the main file)

                bool sourceHasIndividualTracks = audioTrackNames != null && audioTrackNames.Count > 1;

                // Enabled individual source tracks (index > 0, not muted)
                var enabledSourceTracks = new List<int>();
                if (sourceHasIndividualTracks)
                {
                    for (int i = 1; i < audioTrackNames!.Count; i++)
                    {
                        if (mutedAudioTracks == null || !mutedAudioTracks.Contains(i))
                            enabledSourceTracks.Add(i);
                    }
                }

                // Pre-compute which individual track positions map to an enabled source stream
                var indivSourceMap = new Dictionary<int, int>(); // layout position j -> source audio index
                if (sourceHasIndividualTracks)
                {
                    for (int j = 1; j < targetAudioLayout.Count; j++)
                    {
                        int srcIdx = audioTrackNames!.FindIndex(n => string.Equals(n, targetAudioLayout[j], StringComparison.OrdinalIgnoreCase));
                        if (srcIdx > 0 && (mutedAudioTracks == null || !mutedAudioTracks.Contains(srcIdx)))
                            indivSourceMap[j] = srcIdx;
                    }
                }

                // Count how many times each source audio stream index is referenced
                var refCount = new Dictionary<int, int>();
                foreach (int i in enabledSourceTracks)
                {
                    refCount.TryGetValue(i, out int c);
                    refCount[i] = c + 1;
                }
                foreach (int srcIdx in indivSourceMap.Values)
                {
                    refCount.TryGetValue(srcIdx, out int c);
                    refCount[srcIdx] = c + 1;
                }

                // Build asplit filters for streams referenced more than once
                var available = new Dictionary<int, Queue<string>>();
                foreach (var (srcIdx, count) in refCount)
                {
                    if (count <= 1)
                    {
                        available[srcIdx] = new Queue<string>(new[] { $"[0:a:{srcIdx}]" });
                    }
                    else
                    {
                        var labels = Enumerable.Range(0, count).Select(k => $"[split_{srcIdx}_{k}]").ToList();
                        filterParts.Add($"[0:a:{srcIdx}]asplit={count}{string.Join("", labels)}");
                        available[srcIdx] = new Queue<string>(labels);
                    }
                }

                string durationStr = duration.ToString(CultureInfo.InvariantCulture);
                string silenceInput = $"-f lavfi -t {durationStr} -i \"anullsrc=cl=stereo:r=48000\"";
                string atrim = $"atrim=end={durationStr},asetpts=PTS-STARTPTS";

                // Position 0: Full Mix
                if (!sourceHasIndividualTracks)
                {
                    // No individual track metadata -- pass through the source's default audio
                    filterParts.Add($"[0:a:0]{atrim}[out_a0]");
                    mapParts.Add("-map \"[out_a0]\"");
                }
                else if (enabledSourceTracks.Count == 0)
                {
                    extraInputParts.Add(silenceInput);
                    filterParts.Add($"[{silenceInputIdx}:a:0]{atrim}[out_a0]");
                    mapParts.Add("-map \"[out_a0]\"");
                    silenceInputIdx++;
                }
                else if (enabledSourceTracks.Count == 1)
                {
                    int trackIdx = enabledSourceTracks[0];
                    string volFilter = WithAtrim(GetVolumeFilter(audioTrackVolumes, trackIdx), durationStr);
                    filterParts.Add($"{available[trackIdx].Dequeue()}{volFilter}[out_a0]");
                    mapParts.Add("-map \"[out_a0]\"");
                }
                else
                {
                    // Apply per-track volume before mixing
                    var mixInputLabels = new List<string>();
                    foreach (int i in enabledSourceTracks)
                    {
                        double vol = GetTrackVolume(audioTrackVolumes, i);
                        string srcLabel = available[i].Dequeue();
                        if (Math.Abs(vol - 1.0) > 0.001)
                        {
                            string volLabel = $"[vol_mix_{i}]";
                            filterParts.Add($"{srcLabel}volume={vol.ToString(CultureInfo.InvariantCulture)}{volLabel}");
                            mixInputLabels.Add(volLabel);
                        }
                        else
                        {
                            mixInputLabels.Add(srcLabel);
                        }
                    }
                    string inputs = string.Join("", mixInputLabels);
                    filterParts.Add($"{inputs}amix=inputs={enabledSourceTracks.Count}:duration=longest,{atrim}[out_a0]");
                    mapParts.Add("-map \"[out_a0]\"");
                }
                metaParts.Add($"-metadata:s:a:0 title=\"{targetAudioLayout[0]}\"");

                // Positions 1+: individual tracks aligned by name
                for (int j = 1; j < targetAudioLayout.Count; j++)
                {
                    if (indivSourceMap.TryGetValue(j, out int srcIdx))
                    {
                        string volFilter = WithAtrim(GetVolumeFilter(audioTrackVolumes, srcIdx), durationStr);
                        filterParts.Add($"{available[srcIdx].Dequeue()}{volFilter}[out_a{j}]");
                        mapParts.Add($"-map \"[out_a{j}]\"");
                    }
                    else
                    {
                        extraInputParts.Add(silenceInput);
                        filterParts.Add($"[{silenceInputIdx}:a:0]{atrim}[out_a{j}]");
                        mapParts.Add($"-map \"[out_a{j}]\"");
                        silenceInputIdx++;
                    }
                    metaParts.Add($"-metadata:s:a:{j} title=\"{targetAudioLayout[j]}\"");
                }

                filterArgs = filterParts.Count > 0 ? $"-filter_complex \"{string.Join(";", filterParts)}\" " : "";
                extraInputArgs = extraInputParts.Count > 0 ? string.Join(" ", extraInputParts) + " " : "";
                mapArgs = string.Join(" ", mapParts) + " ";
                metadataArgs = string.Join(" ", metaParts) + " ";
            }
            else
            {
                // Legacy paths (keepSeparate=false or no track metadata)
                bool hasMutedTracks = mutedAudioTracks != null && mutedAudioTracks.Count > 0 && audioTrackNames != null && audioTrackNames.Count > 1;
                bool hasVolumeChanges = audioTrackVolumes != null && audioTrackVolumes.Any(kv => Math.Abs(kv.Value - 1.0) > 0.001);
                bool needsAudioProcessing = hasMutedTracks || (hasVolumeChanges && audioTrackNames != null && audioTrackNames.Count > 1);

                if (needsAudioProcessing && audioTrackNames != null)
                {
                    var enabledTracks = new List<int>();
                    for (int i = 1; i < audioTrackNames.Count; i++)
                    {
                        if (mutedAudioTracks == null || !mutedAudioTracks.Contains(i))
                            enabledTracks.Add(i);
                    }

                    if (enabledTracks.Count > 0)
                    {
                        bool anyVolChange = enabledTracks.Any(i => Math.Abs(GetTrackVolume(audioTrackVolumes, i) - 1.0) > 0.001);

                        if (enabledTracks.Count == 1 && !anyVolChange)
                        {
                            mapArgs = $"-map 0:v:0 -map 0:a:{enabledTracks[0]} ";
                        }
                        else
                        {
                            var filterPartsList = new List<string>();
                            var mixInputLabels = new List<string>();

                            foreach (int i in enabledTracks)
                            {
                                double vol = GetTrackVolume(audioTrackVolumes, i);
                                if (Math.Abs(vol - 1.0) > 0.001)
                                {
                                    filterPartsList.Add($"[0:a:{i}]volume={vol.ToString(CultureInfo.InvariantCulture)}[vol_{i}]");
                                    mixInputLabels.Add($"[vol_{i}]");
                                }
                                else
                                {
                                    mixInputLabels.Add($"[0:a:{i}]");
                                }
                            }

                            if (enabledTracks.Count == 1)
                            {
                                // Single track with volume change
                                filterArgs = $"-filter_complex \"{string.Join(";", filterPartsList)}\" ";
                                mapArgs = $"-map 0:v:0 -map \"{mixInputLabels[0]}\" ";
                            }
                            else
                            {
                                string allInputs = string.Join("", mixInputLabels);
                                filterPartsList.Add($"{allInputs}amix=inputs={enabledTracks.Count}:duration=longest[mix]");
                                filterArgs = $"-filter_complex \"{string.Join(";", filterPartsList)}\" ";
                                mapArgs = "-map 0:v:0 -map \"[mix]\" ";
                            }
                        }

                        metadataArgs = "-metadata:s:a:0 title=\"Full Mix\" ";
                    }
                    else
                    {
                        mapArgs = "-map 0:v:0 -an ";
                    }
                }
                else if (settings.ClipKeepSeparateAudioTracks && audioTrackNames != null)
                {
                    mapArgs = "-map 0:v:0 -map 0:a ";
                    for (int i = 0; i < audioTrackNames.Count; i++)
                        metadataArgs += $"-metadata:s:a:{i} title=\"{audioTrackNames[i]}\" ";
                }
            }

            string verboseFlag = filterArgs.Length > 0 || extraInputArgs.Length > 0 ? "-v verbose " : "";
            string scaleFilter = EncodingArgs.GetScaleFilter(settings.ClipResolution);
            string videoFilterArgs = "";

            if (!string.IsNullOrWhiteSpace(scaleFilter))
            {
                if (filterArgs.Length > 0)
                {
                    string existingFilter = filterArgs.Replace("-filter_complex \"", "").TrimEnd();
                    if (existingFilter.EndsWith("\"", StringComparison.Ordinal))
                    {
                        existingFilter = existingFilter[..^1];
                    }

                    filterArgs = $"-filter_complex \"[0:v:0]{scaleFilter}[out_v];{existingFilter}\" ";
                    mapArgs = mapArgs.Contains("-map 0:v:0", StringComparison.Ordinal)
                        ? mapArgs.Replace("-map 0:v:0", "-map \"[out_v]\"")
                        : $"-map \"[out_v]\" {mapArgs}";
                }
                else
                {
                    videoFilterArgs = $"-vf {scaleFilter} ";
                }
            }

            // When using the union layout, force a consistent sample rate on every output audio stream.
            // Source tracks may be 44.1 kHz while the anullsrc silence inputs are 48 kHz, so without this
            // each temp clip's per-slot sample rate depends on whether the slot got real audio or silence.
            // The concat demuxer then uses the first clip's stream params for subsequent clips, playing
            // mismatched samples at the wrong rate (the reported "shrunken audio").
            string audioRateArg = targetAudioLayout != null ? "-ar 48000 " : "";
            string audioCodecArgs = EncodingArgs.GetAudioCodecArgs(settings, audioKbps);
            string arguments = $"-y {verboseFlag}-ss {startTime.ToString(CultureInfo.InvariantCulture)} -t {duration.ToString(CultureInfo.InvariantCulture)} " +
                             $"-i \"{inputFilePath}\" {extraInputArgs}{filterArgs}{mapArgs}{videoCodecArgs} {fpsArg} " +
                             $"{videoFilterArgs}{audioCodecArgs} {audioRateArg}{metadataArgs}-t {duration.ToString(CultureInfo.InvariantCulture)} -movflags +faststart \"{outputFilePath}\"";
            Log.Information("Extracting clip");
            Log.Information($"FFmpeg arguments: {arguments}");

            await RunClipEncode(clipId, arguments, duration, progressCallback);
        }

        private static async Task RunClipEncode(int clipId, string arguments, double duration, Action<double> progressCallback)
        {
            if (ClipCancelled)
                throw new OperationCanceledException();

            try
            {
                await FFmpegService.RunWithProgress(clipId, arguments, duration, progressCallback, process =>
                {
                    lock (ProcessLock)
                    {
                        ActiveFFmpegProcess = process;
                        if (ClipCancelled && !process.HasExited)
                            process.Kill(true);
                    }
                });
            }
            finally
            {
                lock (ProcessLock)
                {
                    ActiveFFmpegProcess = null;
                }
            }
        }

        public static Task CancelClip(int clipId)
        {
            lock (ProcessLock)
            {
                if (ActiveClipId != clipId)
                    return Task.CompletedTask;

                ClipCancelled = true;
                try
                {
                    if (ActiveFFmpegProcess is { HasExited: false } process)
                        process.Kill(true);
                }
                catch (Exception ex)
                {
                    Log.Warning(ex, "[Clip {ClipId}] Could not stop FFmpeg", clipId);
                }
            }

            return Task.CompletedTask;
        }

        private static List<string>? BuildUnionAudioLayout(List<List<string>?> perSegmentTrackNames)
        {
            var union = new List<string> { "Full Mix" };
            foreach (var trackNames in perSegmentTrackNames)
            {
                if (trackNames == null) continue;
                foreach (var name in trackNames.Skip(1))
                {
                    if (!union.Any(u => string.Equals(u, name, StringComparison.OrdinalIgnoreCase)))
                        union.Add(name);
                }
            }
            return union.Count > 1 ? union : null;
        }

        private static List<string>? GetSourceAudioTrackNames(Segment segment)
        {
            try
            {
                var contentType = Enum.Parse<Content.ContentType>(segment.Type);
                string metadataFolderPath = FolderNames.GetMetadataFolderPath(contentType);
                string metadataFilePath = PathUtils.Combine(metadataFolderPath, $"{segment.FileName}.json");

                if (File.Exists(metadataFilePath))
                {
                    var metadataContent = File.ReadAllText(metadataFilePath);
                    var metadata = JsonSerializer.Deserialize<Content>(metadataContent);
                    if (metadata?.AudioTrackNames != null && metadata.AudioTrackNames.Count > 1)
                    {
                        return metadata.AudioTrackNames;
                    }
                }
            }
            catch (Exception ex)
            {
                Log.Warning($"Failed to read source audio track names: {ex.Message}");
            }

            return null;
        }

        private static void SafeDelete(string path)
        {
            try { File.Delete(path); }
            catch (Exception ex) { Log.Information($"Error deleting file {path}: {ex.Message}"); }
        }

        private static string WithAtrim(string filterChain, string durationStr)
        {
            if (filterChain == "acopy")
                return $"atrim=end={durationStr},asetpts=PTS-STARTPTS";
            return $"{filterChain},atrim=end={durationStr},asetpts=PTS-STARTPTS";
        }

        private static double GetTrackVolume(Dictionary<int, double>? audioTrackVolumes, int trackIndex)
        {
            if (audioTrackVolumes != null && audioTrackVolumes.TryGetValue(trackIndex, out double vol))
                return Math.Max(0, Math.Min(1, vol));
            return 1.0;
        }

        private static string GetVolumeFilter(Dictionary<int, double>? audioTrackVolumes, int trackIndex)
        {
            double vol = GetTrackVolume(audioTrackVolumes, trackIndex);
            if (Math.Abs(vol - 1.0) > 0.001)
                return $"volume={vol.ToString(CultureInfo.InvariantCulture)}";
            return "acopy";
        }
    }
}
