using NAudio.CoreAudioApi;
using NAudio.Wave;
using NAudio.Wave.SampleProviders;
using NuGet.Versioning;
using ObsKit.NET;
using ObsKit.NET.Encoders;
using ObsKit.NET.Native.Types;
using ObsKit.NET.Outputs;
using ObsKit.NET.Scenes;
using ObsKit.NET.Signals;
using ObsKit.NET.Sources;
using ScreenLoop.Backend.Core.Models;
using ScreenLoop.Backend.Services;
using ScreenLoop.Backend.Shared;
using ScreenLoop.Backend.Utils;
using Serilog;
using System.Diagnostics;
using System.IO.Compression;
using System.Runtime.InteropServices;
using static ScreenLoop.Backend.Utils.GeneralUtils;
using static ScreenLoop.Backend.App.MessageService;
using System.Net.Http.Json;
using System.Text.Json.Serialization;
using ScreenLoop.Backend.Media;
using ScreenLoop.Backend.App;
using ScreenLoop.Backend.Windows.Audio;
using ScreenLoop.Backend.Windows.Display;
using ScreenLoop.Backend.Windows.Input;
using ScreenLoop.Backend.Windows.Storage;
using System.Threading.Channels;

namespace ScreenLoop.Backend.Recorder
{
    public static class OBSService
    {
        // Constants
        private const uint OBS_SOURCE_FLAG_FORCE_MONO = 1u << 1; // from obs.h

        // Public properties
        public static bool IsInitialized { get; private set; }
        public static string? InstalledOBSVersion { get; private set; } = null;

        // OBS context
        private static ObsContext? _obsContext;

        // OBS scene
        private static Scene? _mainScene;
        private static SceneItem? _displayItem;

        // OBS output resources
        private static RecordingOutput? _output;
        private static ReplayBuffer? _bufferOutput;

        // OBS source resources
        private static MonitorCapture? _displaySource;
        private static readonly List<AudioInputCapture> _micSources = [];
        private static readonly List<AudioOutputCapture> _desktopSources = [];

        // Per-app audio (AudioOutputMode.PerApp): one source per app, added as apps start playing sound.
        // Track 1 is the full mix. Stock OBS allows 6 tracks; ScreenLoop's own OBS build allows 24.
        private static int MaxAudioTracks = 6;
        private const string OtherAppsTrackName = "Other apps";
        private static readonly object _appAudioLock = new();
        private static readonly Dictionary<string, AppCapture> _appSources = new(StringComparer.OrdinalIgnoreCase);
        private static System.Threading.Timer? _appAudioTimer;
        private static bool _appAudioActive;
        private static bool _appAudioSeparateTracks;
        private static int _nextAppTrack; // zero-based track index the next app gets
        private static List<string> _audioTrackNames = [];

        /// <summary>
        /// An app's place in the recording. It stays when the app closes, so the app gets its own
        /// track back when it returns; Source is null in between.
        /// </summary>
        private sealed class AppCapture(AudioApp app, uint mixers)
        {
            public AudioApp App = app;
            public readonly uint Mixers = mixers;
            public Source? Source;
            public SceneItem? Item;
        }

        // OBS encoder resources
        private static VideoEncoder? _videoEncoder;
        private static readonly List<AudioEncoder> _audioEncoders = [];

        // Recording/output state
        private static bool _isStoppingOrStopped = false;
        private static uint _currentBaseWidth;
        private static uint _currentBaseHeight;

        // Replay buffer state
        private static volatile bool _replaySaved = false; // set on an OBS thread

        // Signal connection for replay buffer saved event
        private static SignalConnection? _replaySavedConnection;

        // Threading primitives
        private static readonly SemaphoreSlim _stopRecordingSemaphore = new SemaphoreSlim(1, 1);

        // Log processing queue - prevents OBS thread from blocking on log operations
        private static readonly Channel<(int level, string message)> _logChannel =
            Channel.CreateUnbounded<(int, string)>(new UnboundedChannelOptions
            {
                SingleReader = true,
                SingleWriter = false
            });

        public static async Task<bool> SaveReplayBuffer()
        {
            // Saving restarts the buffer, so it must not overlap a stop (which releases the buffer)
            // or another save (which would only hold the moment since the first one).
            if (!await _stopRecordingSemaphore.WaitAsync(0))
            {
                Log.Warning("Cannot save replay buffer: a save, start or stop is already in progress");
                return false;
            }

            string? savedPath;
            var recording = AppState.Instance.Recording; // may be stopped before the metadata is written
            try
            {
                savedPath = await SaveReplayBufferFile();
                // Restart right away so the next save only holds new footage. Whatever plays between
                // the save and this restart is lost, so don't wait for the thumbnail and waveform.
                if (savedPath != null) await ResetReplayBuffer();
            }
            finally
            {
                _stopRecordingSemaphore.Release();
            }
            if (savedPath == null) return false;

            string game = recording?.Game ?? "Unknown";

            // Ensure file is fully written to disk/network before thumbnail generation
            await EnsureFileReady(savedPath);

            // Create metadata for the buffer recording
            await ContentService.CreateMetadataFile(savedPath, Content.ContentType.Buffer, game, audioTrackNames: recording?.AudioTrackNames);
            await ContentService.CreateThumbnail(savedPath, Content.ContentType.Buffer);
            await ContentService.CreateWaveformFile(savedPath, Content.ContentType.Buffer);

            // Reload content list to include the new buffer file
            await SettingsService.LoadContentFromFolderIntoState(true);

            Log.Information("Replay buffer save process completed successfully");
            return true;
        }

        /// <summary>Writes the buffer to a file and returns its path, or null when that failed.</summary>
        private static async Task<string?> SaveReplayBufferFile()
        {
            // Check if replay buffer is active before trying to save
            if (_bufferOutput == null || !_bufferOutput.IsActive)
            {
                Log.Warning("Cannot save replay buffer: buffer is not active");
                return null;
            }

            Log.Information("Attempting to save replay buffer...");
            _replaySaved = false;

            try
            {
                _bufferOutput.Save();
            }
            catch (Exception ex)
            {
                Log.Warning($"Failed to save replay buffer: {ex.Message}");
                return null;
            }

            // Wait for the save callback to complete (up to 5 seconds)
            Log.Information("Waiting for replay buffer saved callback...");
            int attempts = 0;
            while (!_replaySaved && attempts < 50)
            {
                await Task.Delay(100);
                attempts++;
            }

            if (!_replaySaved)
            {
                Log.Warning("Replay buffer may not have saved correctly");
                return null;
            }

            string? savedPath = _bufferOutput.GetLastReplayPath();

            // Retry a few times if path is not immediately available
            for (int i = 0; i < 10 && string.IsNullOrEmpty(savedPath); i++)
            {
                savedPath = _bufferOutput.GetLastReplayPath();
                if (string.IsNullOrEmpty(savedPath))
                    await Task.Delay(100);
            }

            if (string.IsNullOrEmpty(savedPath))
            {
                Log.Error("Replay buffer path is null or empty");
                return null;
            }

            savedPath = PathUtils.Normalize(savedPath);
            Log.Information($"Replay buffer saved to: {savedPath}");
            return savedPath;
        }

        /// <summary>
        /// Stops and restarts the replay buffer so that subsequent saves
        /// only contain footage recorded after the last save.
        /// </summary>
        private static async Task ResetReplayBuffer()
        {
            if (_bufferOutput == null)
                return;

            Log.Information("Resetting replay buffer...");

            bool stopped = _bufferOutput.Stop(waitForCompletion: true, timeoutMs: 30000);

            if (!stopped)
            {
                Log.Warning("Replay buffer did not stop within timeout for reset. Forcing stop.");
                _bufferOutput.ForceStop();
                await Task.Delay(500);
            }

            bool started = _bufferOutput.Start();

            if (!started)
            {
                string error = _bufferOutput.LastError ?? "Unknown error";
                Log.Error($"Failed to restart replay buffer after reset: {error}");
                _ = ShowModal("Replay buffer failed", "The replay buffer could not be restarted after saving. Stop and start recording to use it again.", "error");
            }
            else
            {
                Log.Information("Replay buffer restarted successfully");
            }
        }

        /// <summary>
        /// Processes OBS log messages from the queue asynchronously.
        /// This runs on a background thread to prevent blocking OBS's internal logging thread.
        /// </summary>
        private static async Task ProcessLogQueueAsync()
        {
            var repeats = new LogRepeatFilter();
            await foreach (var (level, formattedMessage) in _logChannel.Reader.ReadAllAsync())
            {
                try
                {
                    if (repeats.Filter(formattedMessage, DateTime.UtcNow) is string line)
                        Log.Information($"{(ObsLogLevel)level}: {line}");
                }
                catch (Exception e)
                {
                    Log.Error(e.ToString());
                    if (e.StackTrace != null)
                    {
                        Log.Error(e.StackTrace);
                    }
                }
            }
        }

        public static async Task InitializeAsync()
        {
            // Detect GPU vendor early in initialization
            DetectGpuVendor();

            if (IsInitialized)
                return;

            try
            {
                await CheckIfExistsOrDownloadAsync();
            }
            catch (Exception ex)
            {
                Log.Error($"OBS installation failed: {ex.Message}");
                await MessageService.ShowModal(
                    "Recorder Error",
                    "The recorder installation failed. Please check your internet connection and try again. Please restart ScreenLoop.",
                    "error",
                    "Could not install recorder"
                );
                AppState.Instance.HasLoadedObs = true;
                return;
            }

            if (Obs.IsInitialized)
                throw new Exception("Error: OBS is already initialized.");

            // Start the log queue processor before setting the log handler
            _ = Task.Run(ProcessLogQueueAsync);

            try
            {
                // Initialize OBS using ObsKit.NET fluent API
                _obsContext = Obs.Initialize(config =>
                {
                    config
                        .WithLocale("en-US")
                        .WithDataPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "data", "libobs"))
                        .WithModulePath(
                            Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "obs-plugins", "64bit"),
                            Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "data", "obs-plugins", "%module%"))
                        // OBS 33+ packages ship each plugin as core/<module>/<module>.dll with its data alongside
                        .WithModulePath(
                            Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "core", "%module%"),
                            Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "core", "%module%", "data"))
                        .WithVideo(v => v
                            .Resolution(1920, 1080)
                            .Fps(60))
                        .WithAudio(a => a
                            .WithSampleRate(44100)
                            .WithSpeakers(SpeakerLayout.Stereo))
                        .WithLogging((level, message) =>
                        {
                            try
                            {
                                // Queue the message for async processing - this is non-blocking
                                _logChannel.Writer.TryWrite(((int)level, message));
                            }
                            catch
                            {
                                // Silently ignore marshaling errors to never block OBS
                            }
                        });
                });

                // Disable auto-dispose for manual resource management
                Obs.AutoDispose = false;

                InstalledOBSVersion = Obs.Version;
                Log.Information("OBS version: " + InstalledOBSVersion);

                // ScreenLoop's OBS build (github.com/Ku-Tadao/screenloop-obs) is compiled with a 24-track
                // limit and labels itself "-screenloop". Any other obs.dll keeps the stock limit.
                MaxAudioTracks = InstalledOBSVersion?.EndsWith("-screenloop") == true ? 24 : 6;
                AppState.Instance.MaxAudioTracks = MaxAudioTracks;
                Log.Information($"OBS audio track limit: {MaxAudioTracks}");

                // Set available encoders in state
                SetAvailableEncodersInState();

                IsInitialized = true;
                AppState.Instance.HasLoadedObs = true;
                Log.Information("OBS initialized successfully!");

                Log.Information("Game detection disabled; ScreenLoop records display capture only.");

                if (Settings.Instance.AlwaysRecord)
                {
                    Log.Information("Always Record is enabled; starting replay buffer automatically.");
                    _ = Task.Run(async () =>
                    {
                        await Program.FoldersReady;
                        if (Settings.Instance.AlwaysRecord) StartRecording();
                    });
                }
            }
            catch (Exception ex)
            {
                Log.Error($"Failed to initialize OBS: {ex.Message}");
                await MessageService.ShowModal(
                    "Recorder Error",
                    "Failed to initialize the recorder. Please check the logs for more details.",
                    "error",
                    "Could not initialize recorder"
                );
                AppState.Instance.HasLoadedObs = true;
            }
        }

        public static void Shutdown()
        {
            if (!IsInitialized)
            {
                Log.Information("OBS is not initialized, skipping shutdown");
                return;
            }

            try
            {
                Log.Information("Shutting down OBS...");

                // Stop and release everything while libobs is still alive: a WASAPI source still
                // capturing during obs_shutdown pushes audio into freed state and crashes in obs.dll.
                // Don't wait forever on a StopRecording already in progress.
                bool gotLock = _stopRecordingSemaphore.Wait(TimeSpan.FromSeconds(15));
                try
                {
                    _isStoppingOrStopped = true;
                    ReleaseAllForShutdown();
                }
                finally
                {
                    if (gotLock) _stopRecordingSemaphore.Release();
                }

                // Dispose the OBS context to properly clean up OBS resources
                _obsContext?.Dispose();
                _obsContext = null;

                IsInitialized = false;
                Log.Information("OBS shutdown completed successfully");
            }
            catch (Exception ex)
            {
                Log.Error(ex, "Error during OBS shutdown");
            }
        }

        private static void ReleaseAllForShutdown()
        {
            foreach (Output? output in new Output?[] { _bufferOutput, _output })
            {
                if (output == null || output.IsDisposed || !output.IsActive)
                    continue;

                Log.Information("Stopping {Output} before OBS shutdown", output.GetType().Name);
                if (!output.Stop(waitForCompletion: true, timeoutMs: 10000))
                {
                    Log.Warning("Output did not stop within timeout. Forcing stop.");
                    output.ForceStop();
                }
            }

            DisposeOutput();

            DisposeSources();

            DisposeEncoders();

            // Released sources are destroyed on libobs' destruction thread. Let that finish
            // (WASAPI capture threads joined) before obs_shutdown frees what they write into.
            Obs.WaitForDestroyQueue();

            Log.Information("Released outputs, sources and encoders before OBS shutdown");
        }

        /// <summary>
        /// Configures OBS video settings based on the provided dimensions.
        /// </summary>
        /// <param name="is4by3">True if the content was detected as 4:3 and stretched to 16:9.</param>
        private static void ResetVideoSettings(out bool is4by3, uint? customFps = null, uint? customOutputWidth = null, uint? customOutputHeight = null)
        {
            SettingsService.GetPrimaryMonitorResolution(out uint baseWidth, out uint baseHeight);

            // Use custom values if provided, otherwise use defaults
            baseWidth = customOutputWidth ?? baseWidth;
            baseHeight = customOutputHeight ?? baseHeight;

            // Get the maximum height from resolution setting
            SettingsService.GetResolution(Settings.Instance.Resolution, out uint maxWidth, out uint maxHeight);

            // Calculate output dimensions respecting the max height cap while preserving aspect ratio
            uint outputWidth = baseWidth;
            uint outputHeight = baseHeight;

            // Check if the input aspect ratio is close to 4:3 (1.33)
            double aspectRatio = (double)baseWidth / baseHeight;
            is4by3 = Math.Abs(aspectRatio - 4.0 / 3.0) < 0.1 && Settings.Instance.Stretch4By3;

            // If the content is 4:3 and stretching is enabled, stretch it to 16:9 while preserving height
            // Only modify output dimensions, not base dimensions (base = actual capture size)
            if (is4by3)
            {
                // Calculate 16:9 width based on the current height for output only
                outputWidth = (uint)(baseHeight * (16.0 / 9.0));
                Log.Information($"Stretching 4:3 content to 16:9: {baseWidth}x{baseHeight} -> {outputWidth}x{outputHeight}");
            }

            // If content height exceeds max height setting, downscale proportionally
            if (outputHeight > maxHeight)
            {
                double scale = (double)maxHeight / outputHeight;
                outputWidth = (uint)(outputWidth * scale);
                outputHeight = maxHeight;

                // Round to nearest multiple of 4 (required by video encoders)
                // Example: 1279 → 1280 instead of OBS rounding down to 1276
                outputWidth = (uint)(Math.Round(outputWidth / 4.0) * 4);
                outputHeight = (uint)(Math.Round(outputHeight / 4.0) * 4);

                Log.Information($"Downscaling from {baseWidth}x{baseHeight} to {outputWidth}x{outputHeight} (max height: {maxHeight})");
            }

            _currentBaseWidth = baseWidth;
            _currentBaseHeight = baseHeight;

            Obs.SetVideo(v => v
                .BaseResolution(baseWidth, baseHeight)
                .OutputResolution(outputWidth, outputHeight)
                .Fps(customFps ?? 60));
        }

        public static bool StartRecording(string name = "Manual Recording", string exePath = "Unknown", int? pid = null)
        {
            // Held for the whole start: a second start, a stop or a save must not see half-created outputs.
            _stopRecordingSemaphore.Wait();
            try
            {
                return StartRecordingLocked(name, exePath, pid);
            }
            catch (Exception ex)
            {
                // Callers run this in the background, where an exception would vanish and leave the scene capturing.
                Log.Error(ex, "Failed to start recording");
                _ = ex is DirectoryNotFoundException
                    ? ShowModal("Recordings folder unavailable", StorageService.FolderUnavailableMessage, "error")
                    : ShowModal("Recording failed", "Failed to start recording. Check the log for more details.", "error");
                AppState.Instance.PreRecording = null;
                DisposeOutput();
                DisposeSources();
                DisposeEncoders();
                return false;
            }
            finally
            {
                _stopRecordingSemaphore.Release();
            }
        }

        private static bool StartRecordingLocked(string name, string exePath, int? pid)
        {
            if (!IsOBSInstalled())
            {
                Log.Information("OBS is not installed. Skipping recording.");
                return false;
            }

            if (!IsInitialized)
            {
                Log.Information("OBS is not initialized. Skipping recording.");
                return false;
            }

            bool isReplayBufferMode = Settings.Instance.RecordingMode == RecordingMode.Buffer;
            bool isSessionMode = Settings.Instance.RecordingMode == RecordingMode.Session;
            bool isHybridMode = Settings.Instance.RecordingMode == RecordingMode.Hybrid;

            string fileName = Path.GetFileName(exePath);

            // Prevent starting if any output is already active
            if (_bufferOutput != null || _output != null)
            {
                Log.Information("A recording or replay buffer is already in progress.");
                AppState.Instance.PreRecording = null;
                return false;
            }

            // Reset the stopping flag when starting a new recording
            _isStoppingOrStopped = false;

            // Configure video settings specifically for this recording/buffer
            ResetVideoSettings(out _, customFps: (uint)Settings.Instance.FrameRate);

            // Create main scene for this recording
            _mainScene = new Scene("Recording Scene");
            Log.Information("Created recording scene");

            Log.Information("Recording started - using display capture");
            AddMonitorCapture();

            // Set scene as program output
            Obs.SetOutputSource(_mainScene);

            // Create video encoder. The codec can still be unset if encoder enumeration
            // failed or the saved codec was dropped, so fall back instead of crashing.
            Codec? codec = Settings.Instance.Codec ?? SelectDefaultCodec(Settings.Instance.Encoder, AppState.Instance.Codecs);
            if (codec == null)
            {
                Log.Error("No video encoder is available. Aborting recording start.");
                _ = ShowModal("Recording failed", "No video encoder is available. Please restart ScreenLoop.", "error");
                AppState.Instance.PreRecording = null;
                DisposeSources();
                return false;
            }
            Settings.Instance.Codec = codec;

            string encoderId = codec.InternalEncoderId;
            Log.Information($"Using encoder: {codec.FriendlyName} ({encoderId})");

            using var videoEncoderSettings = new ObsKit.NET.Core.Settings();
            videoEncoderSettings.Set("preset", "Quality");
            videoEncoderSettings.Set("profile", "high");
            videoEncoderSettings.Set("use_bufsize", true);
            videoEncoderSettings.Set("rate_control", Settings.Instance.RateControl);
            videoEncoderSettings.Set("keyint_sec", 1);

            switch (Settings.Instance.RateControl)
            {
                case "CBR":
                    int targetBitrateKbps = Settings.Instance.Bitrate;
                    videoEncoderSettings.Set("bitrate", targetBitrateKbps);
                    videoEncoderSettings.Set("max_bitrate", targetBitrateKbps);
                    videoEncoderSettings.Set("bufsize", targetBitrateKbps);
                    break;

                case "VBR":
                    int minBitrateKbps = Settings.Instance.MinBitrate;
                    int maxBitrateKbps = Settings.Instance.MaxBitrate;
                    videoEncoderSettings.Set("bitrate", minBitrateKbps);
                    videoEncoderSettings.Set("max_bitrate", maxBitrateKbps);
                    videoEncoderSettings.Set("bufsize", maxBitrateKbps);
                    break;

                case "CRF":
                    // Software x264 path mainly; no explicit bitrate
                    videoEncoderSettings.Set("crf", Settings.Instance.CrfValue);
                    break;

                case "CQP":
                    // Hardware encoders (NVENC/QSV/AMF) often use cqp/cq; provide both cqp and qp for compatibility
                    videoEncoderSettings.Set("cqp", Settings.Instance.CqLevel);
                    videoEncoderSettings.Set("qp", Settings.Instance.CqLevel);
                    break;

                default:
                    AppState.Instance.PreRecording = null;
                    throw new Exception("Unsupported Rate Control method.");
            }

            // Disable HEVC b-frames on older NVIDIA GPUs (requires compute capability >= 7.0)
            if (encoderId.Equals("jim_hevc_nvenc", StringComparison.OrdinalIgnoreCase) &&
                AppState.Instance.CudaComputeCapability != null &&
                AppState.Instance.CudaComputeCapability < 7.0)
            {
                videoEncoderSettings.Set("bf", 0);
                Log.Information("NVENC b-frames disabled (CUDA compute capability < 7.0)");
            }

            _videoEncoder = new VideoEncoder(encoderId, "ScreenLoop Recorder", videoEncoderSettings);

            // Create audio sources and add to scene
            if (Settings.Instance.InputDevices != null && Settings.Instance.InputDevices.Count > 0)
            {
                foreach (var deviceSetting in Settings.Instance.InputDevices)
                {
                    if (!string.IsNullOrEmpty(deviceSetting.Id))
                    {
                        string sourceName = $"Microphone_{_micSources.Count + 1}";
                        var micSource = deviceSetting.Id == "default"
                            ? AudioInputCapture.FromDefault(sourceName)
                            : AudioInputCapture.FromDevice(deviceSetting.Id, sourceName);

                        // Apply Force Mono if enabled
                        SetForceMono(micSource, Settings.Instance.ForceMonoInputSources);

                        micSource.Volume = deviceSetting.Volume;

                        _mainScene!.AddSource(micSource);
                        _micSources.Add(micSource);

                        if (Settings.Instance.InputNoiseSuppression)
                        {
                            try
                            {
                                var noiseGate = new Source("noise_gate_filter", $"{sourceName}_NoiseGate");
                                noiseGate.Update(s =>
                                {
                                    s.Set("close_threshold", -48.0);
                                    s.Set("open_threshold", -42.0);
                                    s.Set("attack_time", 25L);
                                    s.Set("hold_time", 200L);
                                    s.Set("release_time", 150L);
                                });
                                micSource.AddFilter(noiseGate);
                                Log.Information($"Added noise suppression filter to {sourceName}");
                            }
                            catch (Exception ex)
                            {
                                Log.Warning($"Failed to add noise suppression filter to {sourceName}: {ex.Message}");
                            }
                        }

                        Log.Information($"Added input device: {deviceSetting.Id} as {sourceName} with volume {deviceSetting.Volume}");
                    }
                }
            }

            // Per-app mode records no output device: a device contains every app again, so each
            // app would be in the recording twice and muting its track would not remove it.
            bool perAppAudio = Settings.Instance.AudioOutputMode == AudioOutputMode.PerApp;

            if (!perAppAudio && Settings.Instance.OutputDevices != null && Settings.Instance.OutputDevices.Count > 0)
            {
                foreach (var deviceSetting in Settings.Instance.OutputDevices)
                {
                    if (!string.IsNullOrEmpty(deviceSetting.Id))
                    {
                        string sourceName = $"DesktopAudio_{_desktopSources.Count + 1}";
                        var desktopSource = deviceSetting.Id == "default"
                            ? AudioOutputCapture.FromDefault(sourceName)
                            : AudioOutputCapture.FromDevice(deviceSetting.Id, sourceName);

                        desktopSource.Volume = deviceSetting.Volume;

                        _mainScene!.AddSource(desktopSource);
                        _desktopSources.Add(desktopSource);

                        Log.Information($"Added output device: {deviceSetting.Name} ({deviceSetting.Id}) as {sourceName} with volume {deviceSetting.Volume}");
                    }
                }
            }

            // Configure mixers and audio encoders based on setting.
            // If enabled: Track 1 = Full Mix, Tracks 2..6 = per-source isolated (up to 5 sources)
            // If disabled: Track 1 only (Full Mix)
            var allAudioSources = new List<Source>();
            allAudioSources.AddRange(_micSources);
            allAudioSources.AddRange(_desktopSources);

            // Build list of device names for encoder naming
            var audioDeviceNames = new List<string>();
            if (Settings.Instance.InputDevices != null)
            {
                foreach (var device in Settings.Instance.InputDevices.Where(d => !string.IsNullOrEmpty(d.Id)))
                    audioDeviceNames.Add(device.Name.Replace(" (Default)", "") ?? "Microphone");
            }
            if (!perAppAudio && Settings.Instance.OutputDevices != null)
            {
                foreach (var device in Settings.Instance.OutputDevices.Where(d => !string.IsNullOrEmpty(d.Id)))
                    audioDeviceNames.Add(device.Name.Replace(" (Default)", "") ?? "Desktop Audio");
            }

            bool separateTracks = Settings.Instance.EnableSeparateAudioTracks;
            int maxTracks = MaxAudioTracks;
            // Per-app mode creates every track up front: apps show up during the recording, and an
            // encoder cannot be added once the output has started.
            int perSourceTracks = !separateTracks ? 0
                : perAppAudio ? maxTracks - 1
                : Math.Min(allAudioSources.Count, maxTracks - 1); // the tracks after the full mix
            int trackCount = 1 + perSourceTracks; // Track 1 is always the full mix

            for (int i = 0; i < allAudioSources.Count; i++)
            {
                try
                {
                    // Always include Track 1 (bit 0) as a full mix
                    uint mixersMask = 1u << 0;

                    // If enabled, the first sources each get their own track after the full mix
                    if (separateTracks && i < (maxTracks - 1))
                    {
                        mixersMask |= (uint)(1 << (i + 1));
                    }
                    else
                    {
                        if (separateTracks && i >= (maxTracks - 1))
                            Log.Warning($"Audio source index {i} exceeds {maxTracks - 1} dedicated per-source tracks. It will be available in the master mix (Track 1) only.");
                    }
                    allAudioSources[i].AudioMixers = mixersMask;
                }
                catch (Exception ex)
                {
                    Log.Warning($"Failed to set mixers for audio source {i}: {ex.Message}");
                }
            }

            // Create one audio encoder per track and bind to corresponding mixer index.
            // Also capture the authoritative track name list so downstream code (metadata,
            // clip creation, UI) matches what OBS actually recorded.
            _audioEncoders.Clear();
            var actualAudioTrackNames = new List<string>(trackCount);
            for (int t = 0; t < trackCount; t++)
            {
                // Track 0 is the full mix, tracks 1+ are individual devices
                string encoderName = t == 0
                    ? "Full Mix"
                    : (t - 1 < audioDeviceNames.Count ? audioDeviceNames[t - 1] : $"Audio Track {t + 1}");

                // Tracks still waiting for an app get no name; they are named when an app takes them.
                if (t == 0 || t - 1 < allAudioSources.Count)
                    actualAudioTrackNames.Add(encoderName);
                var audioEncoder = AudioEncoder.CreateAac(encoderName, 128, t);
                _audioEncoders.Add(audioEncoder);
            }

            lock (_appAudioLock)
            {
                _audioTrackNames = actualAudioTrackNames;
                _appAudioSeparateTracks = separateTracks;
                _nextAppTrack = 1 + Math.Min(allAudioSources.Count, maxTracks - 1);
                _appAudioActive = perAppAudio;
                AppAudioService.Reset();
            }
            if (perAppAudio)
            {
                AddNewAudioApps(); // apps that already have audio are captured from the first frame
                // ponytail: 1 s polling, so an app's very first second of sound can be missed.
                // Switch to IAudioSessionNotification if that gap matters.
                _appAudioTimer = new System.Threading.Timer(_ => AddNewAudioApps(), null, 1000, 1000);
            }

            // Paths for session recordings and buffer, organized by game
            string sanitizedGameName = StorageService.SanitizeGameNameForFolder(name);
            string sessionDir = PathUtils.Combine(Settings.Instance.ContentFolder, FolderNames.Sessions, sanitizedGameName);
            string bufferDir = PathUtils.Combine(Settings.Instance.ContentFolder, FolderNames.Buffers, sanitizedGameName);
            if (!Directory.Exists(sessionDir)) Directory.CreateDirectory(sessionDir);
            if (!Directory.Exists(bufferDir)) Directory.CreateDirectory(bufferDir);

            string? videoOutputPath = null; // only set for session/hybrid session output

            // Configure outputs depending on mode
            if (isReplayBufferMode || isHybridMode)
            {
                uint bufferTracksMask = trackCount == 0 ? 0u : (1u << trackCount) - 1u;

                _bufferOutput = new ReplayBuffer("replay_buffer_output", Settings.Instance.ReplayBufferDuration, Settings.Instance.ReplayBufferMaxSize);
                _bufferOutput.SetDirectory(bufferDir);
                _bufferOutput.SetFilenameFormat("%CCYY-%MM-%DD_%hh-%mm-%ss");
                _bufferOutput.Update(s => s.Set("extension", "mp4").Set("tracks", (long)bufferTracksMask));

                // Set encoders
                _bufferOutput.WithVideoEncoder(_videoEncoder);
                for (int t = 0; t < _audioEncoders.Count; t++)
                {
                    _bufferOutput.WithAudioEncoder(_audioEncoders[t], track: t);
                }

                // Connect signal handler for replay saved
                _replaySavedConnection = _bufferOutput!.ConnectSignal(OutputSignal.Saved, OnReplaySaved);
            }

            if (isSessionMode || isHybridMode)
            {
                videoOutputPath = $"{sessionDir}/{DateTime.Now:yyyy-MM-dd_HH-mm-ss}.mp4";

                uint recordTracksMask = trackCount == 0 ? 0u : (1u << trackCount) - 1u;

                bool useHybridMp4 = SupportsHybridMp4();
                Log.Information($"Using recording output type: {(useHybridMp4 ? "mp4_output" : "ffmpeg_muxer")} (Hybrid MP4: {useHybridMp4})");

                if (useHybridMp4)
                {
                    _output = new RecordingOutput("simple_output", videoOutputPath);
                    _output.SetFormat(RecordingFormat.HybridMp4);
                }
                else
                {
                    _output = new RecordingOutput("simple_output", videoOutputPath, "mp4");
                }
                _output.Update(s => s.Set("tracks", (long)recordTracksMask));

                // Set encoders
                _output.WithVideoEncoder(_videoEncoder);
                for (int t = 0; t < _audioEncoders.Count; t++)
                {
                    _output.WithAudioEncoder(_audioEncoders[t], track: t);
                }
            }

            DateTime? startTime = null;
            bool hasPlayedStartSound = false;

            if (_output != null)
            {
                if (!_output.Start())
                {
                    string error = _output.LastError ?? "Unknown error";
                    Log.Error($"Failed to start recording: {error}");
                    Task.Run(() => ShowModal("Recording failed", "Failed to start recording. Check the log for more details.", "error"));
                    Task.Run(() => PlaySound("error", 500));
                    AppState.Instance.PreRecording = null;
                    _ = Task.Run(StopRecording);
                    return false;
                }

                // Set the exact start time for session recording (Full Session has bookmarks)
                startTime = DateTime.Now;
                _ = Task.Run(() => PlaySound("start"));
                hasPlayedStartSound = true;

                Log.Information("Session recording started successfully");
            }

            if (_bufferOutput != null)
            {
                if (!_bufferOutput.Start())
                {
                    string error = _bufferOutput.LastError ?? "Unknown error";
                    Log.Error($"Failed to start replay buffer: {error}");
                    Task.Run(() => ShowModal("Replay buffer failed", "Failed to start replay buffer. Check the log for more details.", "error"));
                    Task.Run(() => PlaySound("error", 500));
                    AppState.Instance.PreRecording = null;
                    _ = Task.Run(StopRecording);
                    return false;
                }

                if (!hasPlayedStartSound)
                {
                    _ = Task.Run(() => PlaySound("start"));
                    hasPlayedStartSound = true;
                }

                Log.Information("Replay buffer started successfully");
            }

            AppState.Instance.Recording = new Recording()
            {
                StartTime = startTime ?? DateTime.Now,
                Game = name,
                FilePath = videoOutputPath,
                FileName = fileName,
                Pid = pid,
                ExePath = exePath,
                AudioTrackNames = actualAudioTrackNames
            };
            // An app may have taken a track since the list above was built.
            lock (_appAudioLock)
                AppState.Instance.Recording.AudioTrackNames = _audioTrackNames;
            AppState.Instance.PreRecording = null;
            _ = MessageService.SendStateToFrontend("OBS Start recording");

            RecordingPreviewService.OnRecordingStarted((uint)Settings.Instance.FrameRate);

            NotifyIconService.SetNotifyIconStatus(NotifyIconState.Recording);

            Log.Information("Recording started: " + videoOutputPath);
            GeneralUtils.SetProcessPriority(ProcessPriorityClass.High);
            return true;
        }

        /// <summary>
        /// Per-app audio: gives each app that has an audio session its own source. Runs at
        /// recording start and then once a second, so apps opened mid-recording are picked up.
        /// With separate tracks on, apps take the free tracks in the order they appear and the
        /// last track is shared by every app after that. A track is never handed to another app.
        /// </summary>
        private static void AddNewAudioApps()
        {
            if (!Monitor.TryEnter(_appAudioLock)) return; // the previous scan is still running
            try
            {
                if (!_appAudioActive || _mainScene == null) return;

                RefreshAppSources();

                var livePids = _appSources.Values.Where(c => c.Source != null && c.App.Pid != null).Select(c => (c.App.Pid!.Value, c.App.Exe)).ToList();
                foreach (var app in AppAudioService.FindNewApps(_appSources.Keys, livePids))
                {
                    try
                    {
                        // An app captured by pid restarted: capture its new process and keep its track.
                        if (_appSources.TryGetValue(app.Key, out var existing))
                        {
                            existing.App = app;
                            if (existing.Source == null) StartAppSource(existing);
                            else SetAppTarget(existing.Source, app);
                            Log.Information($"Per-app audio: {app.Name} restarted, capturing its process {app.Pid}");
                            continue;
                        }

                        uint mixers = 1u << 0; // always part of the full mix
                        string track = "the full mix only";
                        if (_appAudioSeparateTracks && _nextAppTrack < MaxAudioTracks)
                        {
                            mixers |= 1u << _nextAppTrack;
                            var names = new List<string>(_audioTrackNames);
                            if (_nextAppTrack < MaxAudioTracks - 1)
                            {
                                names.Add(names.Contains(app.Name, StringComparer.OrdinalIgnoreCase) ? $"{app.Name} ({app.Exe})" : app.Name);
                                _nextAppTrack++;
                            }
                            else if (names.Count < MaxAudioTracks)
                            {
                                names.Add(OtherAppsTrackName);
                            }
                            track = $"track {names.Count} ({names[^1]})";

                            // A new list every time: metadata writers may be reading the old one.
                            _audioTrackNames = names;
                            if (AppState.Instance.Recording is { } recording)
                                recording.AudioTrackNames = names;
                        }
                        else if (_appAudioSeparateTracks)
                        {
                            Log.Warning($"Per-app audio: no track left for {app.Name}; it is in the full mix only.");
                        }

                        var capture = new AppCapture(app, mixers);
                        _appSources[app.Key] = capture;
                        StartAppSource(capture);
                        Log.Information($"Per-app audio: capturing {app.Name} ({app.Exe}) on {track}");
                    }
                    catch (Exception ex)
                    {
                        Log.Warning($"Per-app audio: failed to capture {app.Exe}: {ex.Message}");
                    }
                }
            }
            finally
            {
                Monitor.Exit(_appAudioLock);
            }
        }

        /// <summary>
        /// Removes the source of an app that closed and adds it again when the app is back. Left alone,
        /// OBS looks for the lost app every 3 seconds, and logs it twice, for as long as the recording runs.
        /// </summary>
        private static void RefreshAppSources()
        {
            Dictionary<string, string>? windows = null; // scanned only when some app is not being captured
            foreach (var capture in _appSources.Values)
            {
                var app = capture.App;
                try
                {
                    bool running = capture.Source != null;
                    bool hooked = capture.Source != null && IsHooked(capture.Source);
                    bool? pidAlive = app.Pid is int pid ? running && AppAudioService.IsRunning(pid) : null;
                    string? window = null;
                    if (pidAlive == null && !hooked)
                        (windows ??= AppAudioService.GetWindowsByExe()).TryGetValue(app.Exe, out window);

                    if (!AppAudioResolver.ShouldCapture(running, pidAlive, hooked, window != null))
                    {
                        if (!running) continue;
                        StopAppSource(capture);
                        Log.Information($"Per-app audio: {app.Name} closed, its track waits for it");
                    }
                    else if (window != null && (!running || window != app.ObsWindow))
                    {
                        // Use the window it has now: for some window classes OBS also needs the title to match.
                        capture.App = app with { ObsWindow = window };
                        if (running)
                        {
                            SetAppTarget(capture.Source!, capture.App);
                            continue;
                        }
                        StartAppSource(capture);
                        Log.Information($"Per-app audio: {app.Name} is back, capturing it on its own track again");
                    }
                }
                catch (Exception ex)
                {
                    Log.Warning($"Per-app audio: failed to update {app.Name}: {ex.Message}");
                }
            }
        }

        private static void StartAppSource(AppCapture capture)
        {
            // OBS starts capturing as it creates the source. Without a target it fails, and only
            // tries again after 3 seconds: the app's first sounds would be missing.
            using var target = AppTarget(new ObsKit.NET.Core.Settings(), capture.App);
            var source = new Source(ApplicationAudioCapture.SourceTypeId, $"AppAudio_{capture.App.Key}", target);
            capture.Source = source;
            source.AudioMixers = capture.Mixers;
            capture.Item = _mainScene!.AddSource(source);
        }

        private static void StopAppSource(AppCapture capture)
        {
            var (item, source) = (capture.Item, capture.Source);
            capture.Item = null;
            capture.Source = null;
            item?.Remove();
            item?.Dispose();
            source?.Dispose();
        }

        // priority 2 = match the window by exe name. process_id (ScreenLoop's OBS build) captures
        // that process instead, for apps whose sound plays in a windowless process.
        private static ObsKit.NET.Core.Settings AppTarget(ObsKit.NET.Core.Settings settings, AudioApp app) =>
            settings.Set("window", app.ObsWindow).Set("priority", 2L).Set("process_id", (long)(app.Pid ?? 0));

        private static void SetAppTarget(Source source, AudioApp app) => source.Update(s => AppTarget(s, app));

        /// <summary>
        /// Whether OBS is capturing the app right now. ApplicationAudioCapture follows this through
        /// signals, but it cannot be created with a target; other sources can miss the first signal.
        /// </summary>
        private static bool IsHooked(Source source)
        {
            var data = new ObsCalldata();
            try
            {
                return proc_handler_call(obs_source_get_proc_handler(source.NativeHandle), "get_hooked", ref data)
                    && calldata_get_data(ref data, "hooked", out byte hooked, 1) && hooked != 0;
            }
            finally
            {
                bfree(data.Stack);
            }
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct ObsCalldata // calldata_t in obs
        {
            public nint Stack;
            public nuint Size;
            public nuint Capacity;
            public byte Fixed;
        }

        [DllImport("obs")]
        private static extern nint obs_source_get_proc_handler(nint source);

        [DllImport("obs")]
        [return: MarshalAs(UnmanagedType.U1)]
        private static extern bool proc_handler_call(nint handler, [MarshalAs(UnmanagedType.LPStr)] string name, ref ObsCalldata data);

        [DllImport("obs")]
        [return: MarshalAs(UnmanagedType.U1)]
        private static extern bool calldata_get_data(ref ObsCalldata data, [MarshalAs(UnmanagedType.LPStr)] string name, out byte value, nuint size);

        [DllImport("obs")]
        private static extern void bfree(nint memory);

        public static void AddMonitorCapture()
        {
            if (_mainScene == null)
            {
                Log.Warning("Cannot add monitor capture: scene not created");
                return;
            }

            int monitorIndex = 0;

            if (Settings.Instance.SelectedDisplay != null)
            {
                int? foundIndex = AppState.Instance.Displays
                    .Select((d, i) => new { Display = d, Index = i })
                    .Where(x => x.Display.DeviceId == Settings.Instance.SelectedDisplay?.DeviceId)
                    .Select(x => (int?)x.Index)
                    .FirstOrDefault();

                if (foundIndex.HasValue)
                {
                    monitorIndex = foundIndex.Value;
                }
                else
                {
                    _ = MessageService.ShowModal("Display recording", $"Could not find selected display. Defaulting to first automatically detected display.", "warning");
                }
            }

            var captureMethod = Settings.Instance.DisplayCaptureMethod switch
            {
                DisplayCaptureMethod.DXGI => MonitorCaptureMethod.DesktopDuplication,
                DisplayCaptureMethod.WGC => MonitorCaptureMethod.WindowsGraphicsCapture,
                _ => MonitorCaptureMethod.Auto
            };

            _displaySource = MonitorCapture.FromMonitor(monitorIndex, "display")
                .SetCaptureMethod(captureMethod);

            // Add to scene (display is behind game capture in layer order)
            _displayItem = _mainScene.AddSource(_displaySource);
            // Here, not at recording start: a display picked mid-recording can have another resolution.
            _displayItem?.SetBounds(ObsBoundsType.ScaleInner, _currentBaseWidth, _currentBaseHeight).SetPosition(0, 0);

            Log.Information($"Display capture added for monitor {monitorIndex} using {Settings.Instance.DisplayCaptureMethod} method");
        }

        public static async Task StopRecording()
        {
            // Prevent race conditions when multiple callers try to stop recording simultaneously
            await _stopRecordingSemaphore.WaitAsync();
            try
            {
                // Check if already stopping or stopped
                if (_isStoppingOrStopped)
                {
                    Log.Information("StopRecording called but already stopping or stopped.");
                    return;
                }

                // Mark as stopping to prevent concurrent stop attempts
                _isStoppingOrStopped = true;

                GeneralUtils.SetProcessPriority(ProcessPriorityClass.Normal);

                RecordingPreviewService.OnRecordingStopped();

                // What is running, not the current setting: the mode can be changed during a recording.
                bool isReplayBufferMode = _bufferOutput != null && _output == null;
                bool isHybridMode = _bufferOutput != null && _output != null;

                if (isReplayBufferMode && _bufferOutput != null)
                {
                    // Stop replay buffer
                    Log.Information("Stopping replay buffer...");
                    bool successfullyStopped = _bufferOutput.Stop(waitForCompletion: true, timeoutMs: 30000);

                    if (successfullyStopped)
                    {
                        Log.Information("Replay buffer stopped.");
                        // Small delay just to be sure
                        Thread.Sleep(200);
                    }
                    else
                    {
                        Log.Warning("Replay buffer did not stop within timeout. Forcing stop.");
                        _bufferOutput.ForceStop();
                        Thread.Sleep(500); // Brief wait after force stop
                    }

                    DisposeOutput();
                    DisposeSources();
                    DisposeEncoders();

                    NotifyIconService.SetNotifyIconStatus(NotifyIconState.Idle);

                    Log.Information("Replay buffer stopped and disposed.");

                    // Reload content list
                    await SettingsService.LoadContentFromFolderIntoState(false);
                }
                else if (!isReplayBufferMode && !isHybridMode && _output != null)
                {
                    // Stop standard recording
                    if (AppState.Instance.Recording != null)
                        AppState.Instance.UpdateRecordingEndTime(DateTime.Now);

                    Log.Information("Stopping recording...");
                    bool successfullyStopped = _output.Stop(waitForCompletion: true, timeoutMs: 30000);

                    if (successfullyStopped)
                    {
                        Log.Information("Recording stopped.");
                        // Small delay just to be sure
                        Thread.Sleep(200);
                    }
                    else
                    {
                        Log.Warning("Recording did not stop within timeout. Forcing stop.");
                        _output.ForceStop();
                        Thread.Sleep(500); // Brief wait after force stop
                    }

                    DisposeOutput();
                    DisposeSources();
                    DisposeEncoders();

                    NotifyIconService.SetNotifyIconStatus(NotifyIconState.Idle);

                    Log.Information("Recording stopped and disposed.");

                    // Might be null or empty if the recording failed to start
                    if (AppState.Instance.Recording != null && AppState.Instance.Recording.FilePath != null)
                    {
                        // Check if we should discard the session due to no manual bookmarks
                        bool hasManualBookmarks = AppState.Instance.Recording.Bookmarks.Any(b => b.Type == BookmarkType.Manual);
                        if (Settings.Instance.DiscardSessionsWithoutBookmarks && !hasManualBookmarks)
                        {
                            Log.Information("Discarding session recording without manual bookmarks");
                            try
                            {
                                if (File.Exists(AppState.Instance.Recording.FilePath))
                                {
                                    File.Delete(AppState.Instance.Recording.FilePath);
                                    Log.Information($"Deleted video file: {AppState.Instance.Recording.FilePath}");
                                }
                            }
                            catch (Exception ex)
                            {
                                Log.Warning($"Failed to delete discarded session file: {ex.Message}");
                            }
                        }
                        else
                        {
                            // Ensure file is fully written to disk/network before thumbnail generation
                            await EnsureFileReady(AppState.Instance.Recording.FilePath!);

                            await ContentService.CreateMetadataFile(AppState.Instance.Recording.FilePath!, Content.ContentType.Session, AppState.Instance.Recording.Game, AppState.Instance.Recording.Bookmarks, audioTrackNames: AppState.Instance.Recording.AudioTrackNames);
                            await ContentService.CreateThumbnail(AppState.Instance.Recording.FilePath!, Content.ContentType.Session);
                            await ContentService.CreateWaveformFile(AppState.Instance.Recording.FilePath!, Content.ContentType.Session);

                            Log.Information($"Recording details:");
                            Log.Information($"Start Time: {AppState.Instance.Recording.StartTime}");
                            Log.Information($"End Time: {AppState.Instance.Recording.EndTime}");
                            Log.Information($"Duration: {AppState.Instance.Recording.Duration}");
                            Log.Information($"File Path: {AppState.Instance.Recording.FilePath}");
                        }
                    }

                    await SettingsService.LoadContentFromFolderIntoState(false);
                }
                else if (isHybridMode)
                {
                    if (AppState.Instance.Recording != null)
                        AppState.Instance.UpdateRecordingEndTime(DateTime.Now);

                    // Stop replay buffer first if running
                    if (_bufferOutput != null)
                    {
                        Log.Information("Hybrid: Stopping replay buffer...");
                        bool successfullyStopped = _bufferOutput.Stop(waitForCompletion: true, timeoutMs: 30000);

                        if (successfullyStopped)
                        {
                            Log.Information("Hybrid: Replay buffer stopped.");
                            // Small delay just to be sure
                            Thread.Sleep(200);
                        }
                        else
                        {
                            Log.Warning("Hybrid: Replay buffer did not stop within timeout. Forcing stop.");
                            _bufferOutput.ForceStop();
                            Thread.Sleep(500);
                        }
                    }

                    // Stop session recording
                    if (_output != null)
                    {
                        Log.Information("Hybrid: Stopping recording...");
                        bool successfullyStopped = _output.Stop(waitForCompletion: true, timeoutMs: 30000);

                        if (successfullyStopped)
                        {
                            Log.Information("Hybrid: Recording stopped.");
                            // Small delay just to be sure
                            Thread.Sleep(200);
                        }
                        else
                        {
                            Log.Warning("Hybrid: Recording did not stop within timeout. Forcing stop.");
                            _output.ForceStop();
                            Thread.Sleep(500);
                        }
                    }

                    DisposeOutput();
                    DisposeSources();
                    DisposeEncoders();

                    NotifyIconService.SetNotifyIconStatus(NotifyIconState.Idle);

                    Log.Information("Hybrid: All outputs stopped and disposed.");

                    if (AppState.Instance.Recording != null && AppState.Instance.Recording.FilePath != null)
                    {
                        // Check if we should discard the session due to no manual bookmarks
                        bool hasManualBookmarks = AppState.Instance.Recording.Bookmarks.Any(b => b.Type == BookmarkType.Manual);
                        if (Settings.Instance.DiscardSessionsWithoutBookmarks && !hasManualBookmarks)
                        {
                            Log.Information("Hybrid: Discarding session recording without manual bookmarks");
                            try
                            {
                                if (File.Exists(AppState.Instance.Recording.FilePath))
                                {
                                    File.Delete(AppState.Instance.Recording.FilePath);
                                    Log.Information($"Deleted video file: {AppState.Instance.Recording.FilePath}");
                                }
                            }
                            catch (Exception ex)
                            {
                                Log.Warning($"Failed to delete discarded session file: {ex.Message}");
                            }
                        }
                        else
                        {
                            // Ensure file is fully written to disk/network before thumbnail generation
                            await EnsureFileReady(AppState.Instance.Recording.FilePath!);

                            await ContentService.CreateMetadataFile(AppState.Instance.Recording.FilePath!, Content.ContentType.Session, AppState.Instance.Recording.Game, AppState.Instance.Recording.Bookmarks, audioTrackNames: AppState.Instance.Recording.AudioTrackNames);
                            await ContentService.CreateThumbnail(AppState.Instance.Recording.FilePath!, Content.ContentType.Session);
                            await ContentService.CreateWaveformFile(AppState.Instance.Recording.FilePath!, Content.ContentType.Session);
                        }
                    }

                    await SettingsService.LoadContentFromFolderIntoState(false);
                }
                else
                {
                    DisposeOutput();
                    DisposeSources();
                    DisposeEncoders();
                    AppState.Instance.Recording = null;
                    AppState.Instance.PreRecording = null;
                }

                await StorageService.EnsureStorageBelowLimit();

                // Reset the recording and pre-recording
                AppState.Instance.Recording = null;
                AppState.Instance.PreRecording = null;
            }
            finally
            {
                _stopRecordingSemaphore.Release();
            }
        }

        private static void OnReplaySaved(nint calldata)
        {
            _replaySaved = true;
            Log.Information("Replay buffer saved callback received");
        }

        private static void SetForceMono(Source source, bool forceMono)
        {
            try
            {
                uint flags = source.Flags;
                bool currentlyMono = (flags & OBS_SOURCE_FLAG_FORCE_MONO) != 0;
                if (forceMono && !currentlyMono)
                {
                    source.Flags = flags | OBS_SOURCE_FLAG_FORCE_MONO;
                }
                else if (!forceMono && currentlyMono)
                {
                    source.Flags = flags & ~OBS_SOURCE_FLAG_FORCE_MONO;
                }
            }
            catch (Exception ex)
            {
                Log.Warning($"Failed to set force mono on source: {ex.Message}");
            }
        }

        public static void DisposeSources()
        {
            // Stop looking for apps before the scene goes away; a scan in progress finishes first.
            lock (_appAudioLock)
            {
                _appAudioActive = false;
                _appAudioTimer?.Dispose();
                _appAudioTimer = null;
            }

            // Dispose the scene (automatically clears output channel and disposes scene items)
            if (_mainScene != null)
            {
                try
                {
                    // The main canvas also references the scene; Dispose alone only drops our reference,
                    // leaving the scene and every source in it (with their capture threads) alive.
                    _mainScene.Remove();
                    _mainScene.Dispose();
                    Log.Information("Scene disposed");
                }
                catch (Exception ex)
                {
                    Log.Warning($"Failed to dispose scene: {ex.Message}");
                }
                _mainScene = null;
            }

            // Clear scene item references
            _displayItem = null;

            // Now dispose sources
            DisposeDisplaySource();

            // Dispose mic sources
            foreach (var micSource in _micSources)
            {
                try
                {
                    micSource.Dispose();
                }
                catch (Exception ex)
                {
                    Log.Warning($"Failed to dispose mic source: {ex.Message}");
                }
            }
            _micSources.Clear();

            // Dispose desktop audio sources
            foreach (var desktopSource in _desktopSources)
            {
                try
                {
                    desktopSource.Dispose();
                }
                catch (Exception ex)
                {
                    Log.Warning($"Failed to dispose desktop source: {ex.Message}");
                }
            }
            _desktopSources.Clear();

            // Dispose per-app audio sources
            foreach (var appSource in _appSources.Values)
            {
                try
                {
                    appSource.Source?.Dispose();
                }
                catch (Exception ex)
                {
                    Log.Warning($"Failed to dispose app audio source: {ex.Message}");
                }
            }
            _appSources.Clear();
        }

        public static void DisposeDisplaySource()
        {
            if (_displayItem != null)
            {
                try
                {
                    Log.Information("Removing display scene item from scene");
                    _displayItem.Remove();
                }
                catch (Exception ex)
                {
                    Log.Warning($"Failed to remove display scene item: {ex.Message}");
                }
                _displayItem = null;
            }

            if (_displaySource != null)
            {
                try
                {
                    Log.Information("Disposing display source (expect OBS 'source destroyed' log to confirm WGC cleanup)");
                    _displaySource.Dispose();
                }
                catch (Exception ex)
                {
                    Log.Warning($"Failed to dispose display source: {ex.Message}");
                }
                _displaySource = null;
            }
        }

        /// <summary>
        /// Releases the encoders. ObsKit.NET does not (Obs.AutoDispose is off); dropping the references
        /// kept the hardware encoder session open until a garbage collection happened to run.
        /// </summary>
        public static void DisposeEncoders()
        {
            _videoEncoder?.Dispose();
            _videoEncoder = null;
            foreach (var encoder in _audioEncoders)
                encoder.Dispose();
            _audioEncoders.Clear();
        }

        /// <summary>
        /// Releases the outputs and signal connections.
        /// </summary>
        public static void DisposeOutput()
        {
            // The signal handler belongs to the output, so disconnect before releasing it.
            _replaySavedConnection?.Dispose();
            _replaySavedConnection = null;
            _output?.Dispose();
            _output = null;
            _bufferOutput?.Dispose();
            _bufferOutput = null;
        }

        public static async Task AvailableOBSVersionsAsync()
        {
            try
            {
                const string catalogUrl = "https://raw.githubusercontent.com/Ku-Tadao/screenloop-obs/main/versions.json";
                using HttpClient client = new();
                client.DefaultRequestHeaders.Add("User-Agent", "ScreenLoop");
                var response = await client.GetFromJsonAsync<List<Core.Models.OBSVersion>>(catalogUrl) ?? [];
                response = response
                    .OrderByDescending(entry => NuGetVersion.TryParse(entry.Version, out var version) ? version : new NuGetVersion(0, 0, 0))
                    .ToList();
                if (response.Count > 0)
                {
                    Log.Information($"Available OBS versions: {string.Join(", ", response.Select(v => v.Version))}");
                }

                SettingsService.SetAvailableOBSVersions(response);
            }
            catch (Exception ex)
            {
                Log.Error($"Failed to get available OBS versions: {ex.Message}");
                SettingsService.SetAvailableOBSVersions(new List<Core.Models.OBSVersion>());
            }
        }

        public static bool IsOBSInstalled()
        {
            string dllPath = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "obs.dll");
            return File.Exists(dllPath);
        }

        public static async Task CheckIfExistsOrDownloadAsync(bool isUpdate = false)
        {
            Log.Information("Checking if OBS is installed");

            // Ensure we have the latest available versions
            await AvailableOBSVersionsAsync();

            if (isUpdate)
            {
                // We need to reinstall the app to apply the update, because all OBS resources are placed in the app directory
                Settings.Instance.PendingOBSUpdate = true;
                SettingsService.SaveSettings();
                await UpdateService.ForceReinstallCurrentVersionAsync();
                await ShowModal("OBS Update", "Please restart ScreenLoop to apply the update.");
                return;
            }

            if (IsOBSInstalled() && !isUpdate && !Settings.Instance.PendingOBSUpdate)
            {
                Log.Information("OBS is installed");
                return;
            }

            string currentDirectory = AppDomain.CurrentDomain.BaseDirectory;

            // Store obs.zip and hash in AppData to preserve them across updates
            string appDataDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "ScreenLoop");
            Directory.CreateDirectory(appDataDir); // Ensure directory exists

            string zipPath = Path.Combine(appDataDir, "obs.zip");
            string localHashPath = Path.Combine(appDataDir, "obs.hash");
            bool needsDownload = true;

            // Determine which version to download
            string? selectedVersion = Settings.Instance.SelectedOBSVersion;
            Core.Models.OBSVersion? versionToDownload = null;

            // If a specific version is selected, try to find it
            if (!string.IsNullOrEmpty(selectedVersion))
            {
                versionToDownload = AppState.Instance.AvailableOBSVersions
                    .FirstOrDefault(v => v.Version == selectedVersion);

                if (versionToDownload == null)
                {
                    Log.Warning($"Selected OBS version {selectedVersion} not found in available versions. Using latest stable version.");
                }
            }

            // If no specific version was selected or found, use the latest non-beta version
            if (versionToDownload == null)
            {
                versionToDownload = AppState.Instance.AvailableOBSVersions
                    .Where(v => !v.IsBeta)
                    .FirstOrDefault();

                Log.Information($"Using latest stable OBS version: {versionToDownload?.Version}");
            }

            // Download the selected or latest version
            if (versionToDownload != null)
            {
                Log.Information($"Using OBS version: {versionToDownload.Version}");
                string remoteHash = versionToDownload.Sha256;
                string actualDownloadUrl = versionToDownload.Url;

                using (var httpClient = new HttpClient())
                {
                    httpClient.DefaultRequestHeaders.Add("User-Agent", "ScreenLoop");

                    // Check if we already have the file with the correct hash
                    if (!isUpdate && File.Exists(zipPath) && File.Exists(localHashPath))
                    {
                        string localHash = await File.ReadAllTextAsync(localHashPath);
                        if (localHash == remoteHash)
                        {
                            Log.Information("Found existing obs.zip with matching hash. Skipping download.");
                            needsDownload = false;
                        }
                        else
                        {
                            Log.Information("Found existing obs.zip but hash doesn't match. Downloading new version.");
                            needsDownload = true;
                        }
                    }

                    // If this is an update or we need to download, proceed with download
                    if (needsDownload)
                    {
                        Log.Information($"Downloading OBS version {versionToDownload.Version}");

                        // Download with progress reporting
                        using var downloadResponse = await httpClient.GetAsync(actualDownloadUrl, HttpCompletionOption.ResponseHeadersRead);
                        downloadResponse.EnsureSuccessStatusCode();

                        var totalBytes = downloadResponse.Content.Headers.ContentLength ?? -1L;
                        using var contentStream = await downloadResponse.Content.ReadAsStreamAsync();
                        using var fileStream = new FileStream(zipPath, FileMode.Create, FileAccess.Write, FileShare.None, 8192, true);

                        var buffer = new byte[8192];
                        long totalBytesRead = 0;
                        int bytesRead;
                        int lastReportedProgress = -1;

                        while ((bytesRead = await contentStream.ReadAsync(buffer, 0, buffer.Length)) > 0)
                        {
                            await fileStream.WriteAsync(buffer, 0, bytesRead);
                            totalBytesRead += bytesRead;

                            if (totalBytes > 0)
                            {
                                int progress = (int)((totalBytesRead * 100) / totalBytes);
                                // Only send update if progress changed (avoid flooding)
                                if (progress != lastReportedProgress)
                                {
                                    lastReportedProgress = progress;
                                    await SendFrontendMessage("ObsDownloadProgress", new { progress, status = "downloading" });
                                }
                            }
                        }

                        await fileStream.DisposeAsync();
                        await using (var downloaded = File.OpenRead(zipPath))
                        {
                            string actualHash = Convert.ToHexString(await System.Security.Cryptography.SHA256.HashDataAsync(downloaded));
                            if (!actualHash.Equals(remoteHash, StringComparison.OrdinalIgnoreCase))
                            {
                                downloaded.Close();
                                File.Delete(zipPath);
                                throw new InvalidDataException("The OBS download does not match its published checksum.");
                            }
                        }

                        // Save the hash for future reference
                        await File.WriteAllTextAsync(localHashPath, remoteHash);

                        Log.Information("Download complete");
                    }
                }

                // This should already be deleted on reinstall, but just in case
                if (Settings.Instance.PendingOBSUpdate)
                {
                    string dataPath = Path.Combine(currentDirectory, "data");
                    if (Directory.Exists(dataPath))
                    {
                        Directory.Delete(dataPath, true);
                    }

                    foreach (string pluginsDir in new[] { "obs-plugins", "core" })
                    {
                        string obsPluginsPath = Path.Combine(currentDirectory, pluginsDir);
                        if (Directory.Exists(obsPluginsPath))
                        {
                            Directory.Delete(obsPluginsPath, true);
                        }
                    }
                }

                try
                {
                    ZipFile.ExtractToDirectory(zipPath, currentDirectory, true);

                    if (Settings.Instance.PendingOBSUpdate)
                    {
                        await ShowModal("OBS Update", $"OBS update to {versionToDownload.Version} applied successfully.");
                        Settings.Instance.PendingOBSUpdate = false;
                        SettingsService.SaveSettings();
                    }
                }
                catch (Exception ex)
                {
                    Log.Error($"Failed to extract OBS: {ex.Message}");
                    await ShowModal("OBS Update", "Failed to apply OBS update. Please try again.", "error");
                    throw;
                }

                Log.Information("OBS setup complete");
                return;
            }

            // If we somehow got here without a version to download, log an error
            var message = "ScreenLoop could not download the OBS runtime. Check your connection and restart ScreenLoop.";
            Log.Error(message);
            await ShowModal("OBS Runtime Unavailable", message, "error");
            AppState.Instance.HasLoadedObs = false;
        }

        public static void PlaySound(string resourceName, int delay = 0)
        {
            Thread.Sleep(delay);
            using var stream = Properties.Resources.ResourceManager.GetStream(resourceName);
            if (stream == null)
                throw new ArgumentException($"Resource '{resourceName}' not found or not a stream.");

            using var reader = new WaveFileReader(stream);
            var sampleProvider = reader.ToSampleProvider();
            var volumeProvider = new VolumeSampleProvider(sampleProvider)
            {
                Volume = Settings.Instance.SoundEffectsVolume
            };

            using var waveOut = new WasapiOut(AudioClientShareMode.Shared, 100);
            waveOut.Init(volumeProvider);
            waveOut.Play();

            while (waveOut.PlaybackState == PlaybackState.Playing)
                Thread.Sleep(10);
        }


        private static readonly Dictionary<string, string> EncoderFriendlyNames =
            new(StringComparer.OrdinalIgnoreCase)
            {
                // ── NVIDIA NVENC ────────────────────────────────────
                ["jim_nvenc"] = "NVIDIA NVENC H.264",
                ["jim_hevc_nvenc"] = "NVIDIA NVENC H.265",
                ["jim_av1_nvenc"] = "NVIDIA NVENC AV1",

                // ── AMD AMF ────────────────────────────────────────
                ["h264_texture_amf"] = "AMD AMF H.264",
                ["h265_texture_amf"] = "AMD AMF H.265",
                ["av1_texture_amf"] = "AMD AMF AV1",

                // ── Intel Quick Sync ───────────────────────────────
                ["obs_qsv11_v2"] = "Intel QSV H.264",
                ["obs_qsv11_hevc"] = "Intel QSV H.265",
                ["obs_qsv11_av1"] = "Intel QSV AV1",

                // ── CPU / software paths ───────────────────────────
                ["obs_x264"] = "Software x264",
                ["ffmpeg_openh264"] = "Software OpenH264",
            };

        private static void SetAvailableEncodersInState()
        {
            Log.Information("Available encoders:");

            // Enumerate all encoder types using ObsKit.NET
            var encoderTypes = Obs.EnumerateEncoderTypes().ToList();
            int idx = 0;

            // Build a fresh list and assign it so the state setter notifies the frontend
            // and a re-initialization cannot append duplicates.
            var codecs = new List<Codec>();

            foreach (var encoderId in encoderTypes)
            {
                EncoderFriendlyNames.TryGetValue(encoderId, out var name);
                string friendlyName = name ?? encoderId;
                bool isHardware = encoderId.Contains("nvenc", StringComparison.OrdinalIgnoreCase) ||
                                  encoderId.Contains("amf", StringComparison.OrdinalIgnoreCase) ||
                                  encoderId.Contains("qsv", StringComparison.OrdinalIgnoreCase);

                Log.Information($"{idx} - {friendlyName} | {encoderId} | {(isHardware ? "Hardware" : "Software")}");
                if (name != null)
                {
                    codecs.Add(new Codec { InternalEncoderId = encoderId, FriendlyName = friendlyName, IsHardwareEncoder = isHardware });
                }
                idx++;
            }

            AppState.Instance.Codecs = codecs;
            Log.Information($"Total encoders found: {idx}");

            if (Settings.Instance.Codec == null)
            {
                Settings.Instance.Codec = SelectDefaultCodec(Settings.Instance.Encoder, AppState.Instance.Codecs);
            }
        }

        public static Codec? SelectDefaultCodec(string encoderType, List<Codec> availableCodecs)
        {
            if (availableCodecs == null || availableCodecs.Count == 0)
            {
                return null;
            }

            Codec? selectedCodec = null;

            if (encoderType == "cpu")
            {
                // Prefer obs_x264 if available
                selectedCodec = availableCodecs.FirstOrDefault(
                    c => c.InternalEncoderId.Equals(
                        "obs_x264",
                        StringComparison.OrdinalIgnoreCase
                    )
                );

                // If not found, fallback to first software (CPU) encoder
                if (selectedCodec == null)
                {
                    selectedCodec = availableCodecs.FirstOrDefault(
                        c => !c.IsHardwareEncoder
                    );
                }
            }
            else if (encoderType == "gpu")
            {
                // Prefer NVIDIA NVENC (jim_nvenc)
                selectedCodec = availableCodecs.FirstOrDefault(
                    c => c.InternalEncoderId.Equals(
                        "jim_nvenc",
                        StringComparison.OrdinalIgnoreCase
                    )
                );

                // If not found, try AMD AMF H.264
                if (selectedCodec == null)
                {
                    selectedCodec = availableCodecs.FirstOrDefault(
                        c => c.InternalEncoderId.Equals(
                            "h264_texture_amf",
                            StringComparison.OrdinalIgnoreCase
                        )
                    );
                }

                // If still not found, fallback to first hardware encoder
                if (selectedCodec == null)
                {
                    selectedCodec = availableCodecs.FirstOrDefault(
                        c => c.IsHardwareEncoder
                    );
                }
            }

            // Ultimate fallback: First available encoder if no match or no selection
            if (selectedCodec == null)
            {
                selectedCodec = availableCodecs.FirstOrDefault();
            }

            return selectedCodec;
        }

        public static bool SupportsHybridMp4()
        {
            string? versionToCheck = Settings.Instance.SelectedOBSVersion ?? InstalledOBSVersion;

            if (string.IsNullOrEmpty(versionToCheck))
                return true;

            string cleanVersion = versionToCheck.Split('-')[0].Trim();
            if (Version.TryParse(cleanVersion, out Version? version))
                return version >= new Version(30, 2);

            return true;
        }

    }
}
