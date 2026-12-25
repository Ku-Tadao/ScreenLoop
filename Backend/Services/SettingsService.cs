using ScreenLoop.Backend.App;
using ScreenLoop.Backend.Core.Models;
using ScreenLoop.Backend.Media;
using ScreenLoop.Backend.Recorder;
using ScreenLoop.Backend.Shared;
using ScreenLoop.Backend.Utils;
using ScreenLoop.Backend.Windows.Display;
using ScreenLoop.Backend.Windows.Input;
using Serilog;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;

namespace ScreenLoop.Backend.Services
{
    internal static class SettingsService
    {
        public static readonly string SettingsFilePath = PathUtils.Normalize(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "ScreenLoop", "settings.json"));
        private static readonly object SaveLock = new();

        public static void SaveSettings()
        {
            if (Program.hasLoadedInitialSettings == false)
            {
                Log.Error("Program has not loaded initial settings. Can't save!");
                return;
            }

            try
            {
                // Ensure the directory exists
                var directory = Path.GetDirectoryName(SettingsFilePath);
                if (directory != null && !Directory.Exists(directory))
                {
                    Directory.CreateDirectory(directory);
                }

                lock (SaveLock)
                {
                    // Serialize and replace atomically so a crash or concurrent save cannot
                    // leave a partially written settings file that looks like a first run.
                    var json = JsonSerializer.Serialize(Settings.Instance, new JsonSerializerOptions
                    {
                        WriteIndented = true
                    });

                    PathUtils.WriteAllTextAtomic(SettingsFilePath, json);
                }
                Log.Information($"Settings saved to {SettingsFilePath}");
            }
            catch (Exception ex)
            {
                Log.Error($"Failed to save settings: {ex.Message}");
            }
        }

        public static bool LoadSettings()
        {
            try
            {
                if (!File.Exists(SettingsFilePath))
                {
                    Log.Information($"Settings file not found at {SettingsFilePath}. Using default settings.");
                    return false;
                }

                var json = File.ReadAllText(SettingsFilePath);

                var options = new JsonSerializerOptions
                {
                    PropertyNameCaseInsensitive = true,
                    Converters = { new JsonStringEnumConverter(JsonNamingPolicy.CamelCase) },
                    ReadCommentHandling = JsonCommentHandling.Skip,
                    AllowTrailingCommas = true,
                    DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
                };

                Settings.Instance.BeginBulkUpdate();

                using (JsonDocument document = JsonDocument.Parse(json))
                {
                    JsonElement root = document.RootElement;

                    foreach (JsonProperty property in root.EnumerateObject())
                    {
                        try
                        {
                            if (property.Value.ValueKind == JsonValueKind.Array)
                            {
                                var propertyName = char.ToUpper(property.Name[0]) + property.Name.Substring(1);
                                var targetProperty = typeof(Settings).GetProperty(
                                    propertyName,
                                    System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.Instance);

                                if (targetProperty != null && targetProperty.CanWrite)
                                {
                                    try
                                    {
                                        Type collectionType = targetProperty.PropertyType;

                                        Type elementType = collectionType.IsGenericType ?
                                            collectionType.GetGenericArguments()[0] : typeof(object);

                                        var listType = typeof(List<>).MakeGenericType(elementType);
                                        var validItems = Activator.CreateInstance(listType);

                                        var addMethod = listType.GetMethod("Add");

                                        foreach (JsonElement itemElement in property.Value.EnumerateArray())
                                        {
                                            try
                                            {
                                                var item = JsonSerializer.Deserialize(itemElement.GetRawText(), elementType, options);
                                                if (item != null)
                                                {
                                                    addMethod?.Invoke(validItems, new[] { item });
                                                }
                                            }
                                            catch (Exception itemEx)
                                            {
                                                Log.Warning($"Failed to deserialize an item in {property.Name}: {itemEx.Message}");
                                            }
                                        }

                                        targetProperty.SetValue(Settings.Instance, validItems);
                                    }
                                    catch (Exception collEx)
                                    {
                                        Log.Warning($"Failed to process collection property {property.Name}: {collEx.Message}");
                                    }
                                }
                            }
                            else if (property.Value.ValueKind == JsonValueKind.Object)
                            {
                                var propertyName = char.ToUpper(property.Name[0]) + property.Name.Substring(1);
                                var targetProperty = typeof(Settings).GetProperty(
                                    propertyName,
                                    System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.Instance);

                                if (targetProperty != null && targetProperty.CanWrite)
                                {
                                    try
                                    {
                                        var value = JsonSerializer.Deserialize(property.Value.GetRawText(), targetProperty.PropertyType, options);
                                        if (value != null)
                                        {
                                            targetProperty.SetValue(Settings.Instance, value);
                                        }
                                    }
                                    catch (Exception objEx)
                                    {
                                        Log.Warning($"Failed to deserialize object property {property.Name}: {objEx.Message}");
                                    }
                                }
                            }
                            else
                            {
                                var propertyName = char.ToUpper(property.Name[0]) + property.Name.Substring(1);
                                var targetProperty = typeof(Settings).GetProperty(
                                    propertyName,
                                    System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.Instance);

                                if (targetProperty != null && targetProperty.CanWrite)
                                {
                                    try
                                    {
                                        var value = JsonSerializer.Deserialize(property.Value.GetRawText(), targetProperty.PropertyType, options);
                                        if (value != null)
                                        {
                                            targetProperty.SetValue(Settings.Instance, value);
                                        }
                                    }
                                    catch (Exception primEx)
                                    {
                                        Log.Warning($"Failed to deserialize primitive property {property.Name}: {primEx.Message}");
                                    }
                                }
                            }
                        }
                        catch (Exception propEx)
                        {
                            Log.Warning($"Error processing property {property.Name}: {propEx.Message}");
                        }
                    }
                }

                Settings.Instance.RunOnStartup = StartupService.GetStartupStatus();
                Settings.Instance.RecordingMode = RecordingMode.Buffer;
                if (Settings.Instance.AudioOutputMode != AudioOutputMode.PerApp)
                    Settings.Instance.AudioOutputMode = AudioOutputMode.All;
                Settings.Instance.InputNoiseSuppression = false;
                Settings.Instance.ShowGameBackground = false;
                Settings.Instance.EnableAi = false;
                Settings.Instance.AutoGenerateHighlights = false;

                // CreateBookmark only fires in Session/Hybrid mode, and RecordingMode is
                // pinned to Buffer above, so the keybind can never fire. Drop it rather than
                // offer a binding that silently does nothing. Without it no recording can get a
                // manual bookmark, and DiscardSessionsWithoutBookmarks would delete all of them.
                Settings.Instance.DiscardSessionsWithoutBookmarks = false;
                Settings.Instance.Keybindings.RemoveAll(k => k.Action == KeybindAction.CreateBookmark);

                AppState.Instance.GpuVendor = GeneralUtils.DetectGpuVendor();
                if (AppState.Instance.GpuVendor == GeneralUtils.GpuVendor.Nvidia)
                {
                    AppState.Instance.CudaComputeCapability = GeneralUtils.DetectCudaComputeCapability();
                }

                Log.Information("Settings loaded from {0}", SettingsFilePath);

                // Program saves right after this; saving is refused until it has the loaded settings.
                Settings.Instance._isBulkUpdating = false;
                return true;
            }
            catch (Exception ex)
            {
                Settings.Instance._isBulkUpdating = false;
                Log.Error(ex, "Failed to load settings; starting with defaults. The unreadable file is kept as settings.json.corrupt");
                // The defaults are saved over the file next, which would destroy the user's settings.
                try { File.Copy(SettingsFilePath, SettingsFilePath + ".corrupt", overwrite: true); }
                catch (Exception copyEx) { Log.Error(copyEx, "Could not keep a copy of the unreadable settings"); }
                return false;
            }
        }

        public static async Task HandleUpdateSettings(JsonElement settingsElement)
        {
            try
            {
                var options = new JsonSerializerOptions
                {
                    PropertyNameCaseInsensitive = true,
                    Converters = { new JsonStringEnumConverter(JsonNamingPolicy.CamelCase) }
                };

                // The UI sends only what the user changed; everything else keeps its current value.
                JsonObject merged = JsonSerializer.SerializeToNode(Settings.Instance, options)!.AsObject();
                foreach (JsonProperty change in settingsElement.EnumerateObject())
                {
                    merged[change.Name] = JsonNode.Parse(change.Value.GetRawText());
                }
                var updatedSettings = merged.Deserialize<Settings>(options);

                if (updatedSettings != null)
                {
                    await UpdateSettingsInstance(updatedSettings);
                }
            }
            catch (Exception ex)
            {
                Log.Error(ex, "Failed to update settings");
                // Some of the changes may be applied already: save those, and show the UI what is in effect.
                Settings.Instance.EndBulkUpdateAndSaveSettings();
            }
        }

        private static async Task UpdateSettingsInstance(Settings updatedSettings)
        {
            var settings = Settings.Instance;
            bool hasChanges = false;

            // Begin bulk update to suppress multiple state updates
            settings.BeginBulkUpdate();

            // Update ClipClearSegmentsAfterCreatingClip
            if (settings.ClipClearSegmentsAfterCreatingClip != updatedSettings.ClipClearSegmentsAfterCreatingClip)
            {
                Log.Information($"ClipClearSegmentsAfterCreatingClip changed from '{settings.ClipClearSegmentsAfterCreatingClip}' to '{updatedSettings.ClipClearSegmentsAfterCreatingClip}'");
                settings.ClipClearSegmentsAfterCreatingClip = updatedSettings.ClipClearSegmentsAfterCreatingClip;
                hasChanges = true;
            }

            // Update ClipEncoder
            if (settings.ClipEncoder != updatedSettings.ClipEncoder)
            {
                Log.Information($"ClipEncoder changed from '{settings.ClipEncoder}' to '{updatedSettings.ClipEncoder}'");
                settings.ClipEncoder = updatedSettings.ClipEncoder;
                hasChanges = true;
            }

            // Update ClipQualityCpu
            if (settings.ClipQualityCpu != updatedSettings.ClipQualityCpu)
            {
                Log.Information($"ClipQualityCpu changed from '{settings.ClipQualityCpu}' to '{updatedSettings.ClipQualityCpu}'");
                settings.ClipQualityCpu = updatedSettings.ClipQualityCpu;
                hasChanges = true;
            }

            // Update ClipQualityGpu
            if (settings.ClipQualityGpu != updatedSettings.ClipQualityGpu)
            {
                Log.Information($"ClipQualityGpu changed from '{settings.ClipQualityGpu}' to '{updatedSettings.ClipQualityGpu}'");
                settings.ClipQualityGpu = updatedSettings.ClipQualityGpu;
                hasChanges = true;
            }

            // Update ClipVideoBitrate
            if (settings.ClipVideoBitrate != updatedSettings.ClipVideoBitrate)
            {
                Log.Information($"ClipVideoBitrate changed from '{settings.ClipVideoBitrate} Kbps' to '{updatedSettings.ClipVideoBitrate} Kbps'");
                settings.ClipVideoBitrate = updatedSettings.ClipVideoBitrate;
                hasChanges = true;
            }

            // Update ClipCodec
            if (settings.ClipCodec != updatedSettings.ClipCodec)
            {
                Log.Information($"ClipCodec changed from '{settings.ClipCodec}' to '{updatedSettings.ClipCodec}'");
                settings.ClipCodec = updatedSettings.ClipCodec;
                hasChanges = true;
            }

            // Update ClipResolution
            if (settings.ClipResolution != updatedSettings.ClipResolution)
            {
                Log.Information($"ClipResolution changed from '{settings.ClipResolution}' to '{updatedSettings.ClipResolution}'");
                settings.ClipResolution = updatedSettings.ClipResolution;
                hasChanges = true;
            }

            // Update ClipFps
            if (settings.ClipFps != updatedSettings.ClipFps)
            {
                Log.Information($"ClipFps changed from '{settings.ClipFps}' to '{updatedSettings.ClipFps}'");
                settings.ClipFps = updatedSettings.ClipFps;
                hasChanges = true;
            }

            // Update ClipAudioQuality
            if (settings.ClipAudioQuality != updatedSettings.ClipAudioQuality)
            {
                Log.Information($"ClipAudioQuality changed from '{settings.ClipAudioQuality}' to '{updatedSettings.ClipAudioQuality}'");
                settings.ClipAudioQuality = updatedSettings.ClipAudioQuality;
                hasChanges = true;
            }

            // Update ClipAudioCodec
            if (settings.ClipAudioCodec != updatedSettings.ClipAudioCodec)
            {
                Log.Information($"ClipAudioCodec changed from '{settings.ClipAudioCodec}' to '{updatedSettings.ClipAudioCodec}'");
                settings.ClipAudioCodec = updatedSettings.ClipAudioCodec;
                hasChanges = true;
            }

            // Update ClipPreset
            if (settings.ClipPreset != updatedSettings.ClipPreset)
            {
                Log.Information($"ClipPreset changed from '{settings.ClipPreset}' to '{updatedSettings.ClipPreset}'");
                settings.ClipPreset = updatedSettings.ClipPreset;
                hasChanges = true;
            }

            // Update ClipKeepSeparateAudioTracks
            if (settings.ClipKeepSeparateAudioTracks != updatedSettings.ClipKeepSeparateAudioTracks)
            {
                Log.Information($"ClipKeepSeparateAudioTracks changed from '{settings.ClipKeepSeparateAudioTracks}' to '{updatedSettings.ClipKeepSeparateAudioTracks}'");
                settings.ClipKeepSeparateAudioTracks = updatedSettings.ClipKeepSeparateAudioTracks;
                hasChanges = true;
            }

            // Update SoundEffectsVolume
            if (settings.SoundEffectsVolume != updatedSettings.SoundEffectsVolume)
            {
                Log.Information($"SoundEffectsVolume changed from '{settings.SoundEffectsVolume}' to '{updatedSettings.SoundEffectsVolume}'");
                settings.SoundEffectsVolume = updatedSettings.SoundEffectsVolume;
                // Play the sound with the new volume to provide immediate feedback
                _ = Task.Run(() => OBSService.PlaySound("start"));
                hasChanges = true;
            }

            // Update ShowNewBadgeOnVideos
            if (settings.ShowNewBadgeOnVideos != updatedSettings.ShowNewBadgeOnVideos)
            {
                Log.Information($"ShowNewBadgeOnVideos changed from '{settings.ShowNewBadgeOnVideos}' to '{updatedSettings.ShowNewBadgeOnVideos}'");
                settings.ShowNewBadgeOnVideos = updatedSettings.ShowNewBadgeOnVideos;
                hasChanges = true;
            }

            updatedSettings.RecordingMode = RecordingMode.Buffer;
            if (updatedSettings.AudioOutputMode != AudioOutputMode.PerApp)
                updatedSettings.AudioOutputMode = AudioOutputMode.All;
            updatedSettings.InputNoiseSuppression = false;
            updatedSettings.ShowGameBackground = false;
            updatedSettings.EnableAi = false;
            updatedSettings.AutoGenerateHighlights = false;
            updatedSettings.DiscardSessionsWithoutBookmarks = false;
            updatedSettings.Keybindings?.RemoveAll(k => k.Action == KeybindAction.CreateBookmark);

            // Update ShowGameBackground
            if (settings.ShowGameBackground != updatedSettings.ShowGameBackground)
            {
                Log.Information($"ShowGameBackground changed from '{settings.ShowGameBackground}' to '{updatedSettings.ShowGameBackground}'");
                settings.ShowGameBackground = updatedSettings.ShowGameBackground;
                hasChanges = true;
            }

            // Update ShowAudioWaveformInTimeline
            if (settings.ShowAudioWaveformInTimeline != updatedSettings.ShowAudioWaveformInTimeline)
            {
                Log.Information($"ShowAudioWaveformInTimeline changed from '{settings.ShowAudioWaveformInTimeline}' to '{updatedSettings.ShowAudioWaveformInTimeline}'");
                settings.ShowAudioWaveformInTimeline = updatedSettings.ShowAudioWaveformInTimeline;
                hasChanges = true;
            }

            // Update EnableSeparateAudioTracks
            if (settings.EnableSeparateAudioTracks != updatedSettings.EnableSeparateAudioTracks)
            {
                Log.Information($"EnableSeparateAudioTracks changed from '{settings.EnableSeparateAudioTracks}' to '{updatedSettings.EnableSeparateAudioTracks}'");
                settings.EnableSeparateAudioTracks = updatedSettings.EnableSeparateAudioTracks;
                hasChanges = true;
            }

            // Update AudioOutputMode
            if (settings.AudioOutputMode != updatedSettings.AudioOutputMode)
            {
                Log.Information($"AudioOutputMode changed from '{settings.AudioOutputMode}' to '{updatedSettings.AudioOutputMode}'");
                settings.AudioOutputMode = updatedSettings.AudioOutputMode;
                hasChanges = true;
            }

            // Update VideoQualityPreset
            if (settings.VideoQualityPreset != updatedSettings.VideoQualityPreset)
            {
                Log.Information($"VideoQualityPreset changed from '{settings.VideoQualityPreset}' to '{updatedSettings.VideoQualityPreset}'");
                settings.VideoQualityPreset = updatedSettings.VideoQualityPreset;
                hasChanges = true;
            }

            // Update ClipQualityPreset
            if (settings.ClipQualityPreset != updatedSettings.ClipQualityPreset)
            {
                Log.Information($"ClipQualityPreset changed from '{settings.ClipQualityPreset}' to '{updatedSettings.ClipQualityPreset}'");
                settings.ClipQualityPreset = updatedSettings.ClipQualityPreset;
                hasChanges = true;
            }

            if (settings.RemoveOriginalAfterCompression != updatedSettings.RemoveOriginalAfterCompression)
            {
                Log.Information($"RemoveOriginalAfterCompression changed from '{settings.RemoveOriginalAfterCompression}' to '{updatedSettings.RemoveOriginalAfterCompression}'");
                settings.RemoveOriginalAfterCompression = updatedSettings.RemoveOriginalAfterCompression;
                hasChanges = true;
            }

            // Update DiscardSessionsWithoutBookmarks
            if (settings.DiscardSessionsWithoutBookmarks != updatedSettings.DiscardSessionsWithoutBookmarks)
            {
                Log.Information($"DiscardSessionsWithoutBookmarks changed from '{settings.DiscardSessionsWithoutBookmarks}' to '{updatedSettings.DiscardSessionsWithoutBookmarks}'");
                settings.DiscardSessionsWithoutBookmarks = updatedSettings.DiscardSessionsWithoutBookmarks;
                hasChanges = true;
            }

            // Update GameIntegrations
            if (updatedSettings.GameIntegrations != null)
            {
                var current = settings.GameIntegrations;
                var updated = updatedSettings.GameIntegrations;

                if (current.CounterStrike2.Enabled != updated.CounterStrike2.Enabled)
                {
                    Log.Information($"GameIntegrations.CounterStrike2.Enabled changed from '{current.CounterStrike2.Enabled}' to '{updated.CounterStrike2.Enabled}'");
                    current.CounterStrike2.Enabled = updated.CounterStrike2.Enabled;
                    hasChanges = true;
                }
                if (current.LeagueOfLegends.Enabled != updated.LeagueOfLegends.Enabled)
                {
                    Log.Information($"GameIntegrations.LeagueOfLegends.Enabled changed from '{current.LeagueOfLegends.Enabled}' to '{updated.LeagueOfLegends.Enabled}'");
                    current.LeagueOfLegends.Enabled = updated.LeagueOfLegends.Enabled;
                    hasChanges = true;
                }
                if (current.Pubg.Enabled != updated.Pubg.Enabled)
                {
                    Log.Information($"GameIntegrations.Pubg.Enabled changed from '{current.Pubg.Enabled}' to '{updated.Pubg.Enabled}'");
                    current.Pubg.Enabled = updated.Pubg.Enabled;
                    hasChanges = true;
                }
                if (current.RocketLeague.Enabled != updated.RocketLeague.Enabled)
                {
                    Log.Information($"GameIntegrations.RocketLeague.Enabled changed from '{current.RocketLeague.Enabled}' to '{updated.RocketLeague.Enabled}'");
                    current.RocketLeague.Enabled = updated.RocketLeague.Enabled;
                    hasChanges = true;
                }
            }

            // ContentFolder and CacheFolder change only through SetVideoLocation and SetCacheLocation.

            // Update RecordingMode
            if (settings.RecordingMode != updatedSettings.RecordingMode)
            {
                Log.Information($"RecordingMode changed from '{settings.RecordingMode}' to '{updatedSettings.RecordingMode}'");
                settings.RecordingMode = updatedSettings.RecordingMode;
                hasChanges = true;
            }

            // Update ReplayBufferDuration
            if (settings.ReplayBufferDuration != updatedSettings.ReplayBufferDuration)
            {
                Log.Information($"ReplayBufferDuration changed from '{settings.ReplayBufferDuration}' to '{updatedSettings.ReplayBufferDuration}'");
                settings.ReplayBufferDuration = updatedSettings.ReplayBufferDuration;
                hasChanges = true;
            }

            // Update ReplayBufferMaxSize
            if (settings.ReplayBufferMaxSize != updatedSettings.ReplayBufferMaxSize)
            {
                Log.Information($"ReplayBufferMaxSize changed from '{settings.ReplayBufferMaxSize}' to '{updatedSettings.ReplayBufferMaxSize}'");
                settings.ReplayBufferMaxSize = updatedSettings.ReplayBufferMaxSize;
                hasChanges = true;
            }

            // Update Resolution
            if (settings.Resolution != updatedSettings.Resolution)
            {
                Log.Information($"Resolution changed from '{settings.Resolution}' to '{updatedSettings.Resolution}'");
                settings.Resolution = updatedSettings.Resolution;
                hasChanges = true;
            }

            // Update FrameRate
            if (settings.FrameRate != updatedSettings.FrameRate)
            {
                Log.Information($"FrameRate changed from '{settings.FrameRate}' to '{updatedSettings.FrameRate}'");
                settings.FrameRate = updatedSettings.FrameRate;
                hasChanges = true;
            }

            // Update Stretch4By3
            if (settings.Stretch4By3 != updatedSettings.Stretch4By3)
            {
                Log.Information($"Stretch4By3 changed from '{settings.Stretch4By3}' to '{updatedSettings.Stretch4By3}'");
                settings.Stretch4By3 = updatedSettings.Stretch4By3;
                hasChanges = true;
            }

            // Update Bitrate
            if (settings.Bitrate != updatedSettings.Bitrate)
            {
                Log.Information($"Bitrate changed from '{settings.Bitrate} Kbps' to '{updatedSettings.Bitrate} Kbps'");
                settings.Bitrate = updatedSettings.Bitrate;
                hasChanges = true;
            }

            // Update MinBitrate (VBR only)
            if (settings.MinBitrate != updatedSettings.MinBitrate)
            {
                Log.Information($"MinBitrate changed from '{settings.MinBitrate} Kbps' to '{updatedSettings.MinBitrate} Kbps'");
                settings.MinBitrate = updatedSettings.MinBitrate;
                hasChanges = true;
            }

            // Update MaxBitrate (VBR only)
            if (settings.MaxBitrate != updatedSettings.MaxBitrate)
            {
                Log.Information($"MaxBitrate changed from '{settings.MaxBitrate} Kbps' to '{updatedSettings.MaxBitrate} Kbps'");
                settings.MaxBitrate = updatedSettings.MaxBitrate;
                hasChanges = true;
            }

            // Update Encoder
            bool hasAutoSelectedCodec = false;
            bool hasAutoSelectedRateControl = false;
            if (settings.Encoder != updatedSettings.Encoder)
            {
                Log.Information($"Encoder changed from '{settings.Encoder}' to '{updatedSettings.Encoder}'");
                settings.Encoder = updatedSettings.Encoder;

                // When encoder changes, automatically select an appropriate codec
                var newCodec = OBSService.SelectDefaultCodec(settings.Encoder, AppState.Instance.Codecs);
                if (newCodec != null && (settings.Codec == null || !settings.Codec.Equals(newCodec)))
                {
                    Log.Information($"Automatically changing codec to '{newCodec.FriendlyName}' based on encoder change");
                    settings.Codec = newCodec;
                    hasAutoSelectedCodec = true;
                }

                // Ensure CRF is only used with CPU encoder; if user switches to GPU, switch to CQP
                if (settings.Encoder == "gpu" && settings.RateControl == "CRF")
                {
                    Log.Information($"Automatically changing RateControl from 'CRF' to 'CQP' because encoder is GPU");
                    settings.RateControl = "CQP";
                    hasAutoSelectedRateControl = true;
                }
                else if (settings.Encoder == "cpu" && settings.RateControl == "CQP")
                {
                    Log.Information($"Automatically changing RateControl from 'CQP' to 'CRF' because encoder is CPU");
                    settings.RateControl = "CRF";
                    hasAutoSelectedRateControl = true;
                }

                hasChanges = true;
            }

            // Update Codec
            if (settings.Codec != null && updatedSettings.Codec != null && !settings.Codec.Equals(updatedSettings.Codec) && !hasAutoSelectedCodec)
            {
                if (!OBSService.IsInitialized)
                {
                    Log.Warning($"Codec change before OBS initialization, skipping");
                }
                else
                {
                    Log.Information($"Codec changed from '{settings.Codec.FriendlyName}' to '{updatedSettings.Codec.FriendlyName}'");
                    settings.Codec = updatedSettings.Codec;
                    hasChanges = true;
                }
            }

            // Update StorageLimit
            if (settings.StorageLimit != updatedSettings.StorageLimit)
            {
                Log.Information($"StorageLimit changed from '{settings.StorageLimit} GB' to '{updatedSettings.StorageLimit} GB'");
                settings.StorageLimit = updatedSettings.StorageLimit;
                hasChanges = true;
            }

            // Update InputDevice
            if (!settings.InputDevices.SequenceEqual(updatedSettings.InputDevices, new DeviceSettingEqualityComparer()))
            {
                Log.Information($"InputDevice changed from '[{string.Join(", ", settings.InputDevices.Select(d => $"{d.Name}"))}]' to '[{string.Join(", ", updatedSettings.InputDevices.Select(d => $"{d.Name}"))}]'");
                settings.InputDevices = updatedSettings.InputDevices;
                hasChanges = true;
            }

            // Update OutputDevice
            if (!settings.OutputDevices.SequenceEqual(updatedSettings.OutputDevices, new DeviceSettingEqualityComparer()))
            {
                Log.Information($"OutputDevice changed from '[{string.Join(", ", settings.OutputDevices.Select(d => $"{d.Name}"))}]' to '[{string.Join(", ", updatedSettings.OutputDevices.Select(d => $"{d.Name}"))}]'");
                settings.OutputDevices = updatedSettings.OutputDevices;
                hasChanges = true;
            }

            // Update ForceMonoInputSources
            if (settings.ForceMonoInputSources != updatedSettings.ForceMonoInputSources)
            {
                Log.Information($"ForceMonoInputSources changed from '{settings.ForceMonoInputSources}' to '{updatedSettings.ForceMonoInputSources}'");
                settings.ForceMonoInputSources = updatedSettings.ForceMonoInputSources;
                hasChanges = true;
            }

            // Update InputNoiseSuppression
            if (settings.InputNoiseSuppression != updatedSettings.InputNoiseSuppression)
            {
                Log.Information($"InputNoiseSuppression changed from '{settings.InputNoiseSuppression}' to '{updatedSettings.InputNoiseSuppression}'");
                settings.InputNoiseSuppression = updatedSettings.InputNoiseSuppression;
                hasChanges = true;
            }

            // Update RateControl
            if (settings.RateControl != updatedSettings.RateControl && !hasAutoSelectedRateControl)
            {
                Log.Information($"RateControl changed from '{settings.RateControl}' to '{updatedSettings.RateControl}'");
                settings.RateControl = updatedSettings.RateControl;
                hasChanges = true;
            }

            // Update CrfValue
            if (settings.CrfValue != updatedSettings.CrfValue)
            {
                Log.Information($"CrfValue changed from '{settings.CrfValue}' to '{updatedSettings.CrfValue}'");
                settings.CrfValue = updatedSettings.CrfValue;
                hasChanges = true;
            }

            // Update CqLevel
            if (settings.CqLevel != updatedSettings.CqLevel)
            {
                Log.Information($"CqLevel changed from '{settings.CqLevel}' to '{updatedSettings.CqLevel}'");
                settings.CqLevel = updatedSettings.CqLevel;
                hasChanges = true;
            }

            // Update SelectedDisplay
            if ((settings.SelectedDisplay == null && updatedSettings.SelectedDisplay != null) ||
                (settings.SelectedDisplay != null && updatedSettings.SelectedDisplay == null) ||
                (settings.SelectedDisplay != null && updatedSettings.SelectedDisplay != null && !settings.SelectedDisplay.Equals(updatedSettings.SelectedDisplay)))
            {
                Log.Information($"SelectedDisplay changed from '{settings.SelectedDisplay}' to '{updatedSettings.SelectedDisplay}'");
                settings.SelectedDisplay = updatedSettings.SelectedDisplay;

                // Update display source if we have a recording
                if (AppState.Instance.Recording != null)
                {
                    OBSService.DisposeDisplaySource();
                    OBSService.AddMonitorCapture();
                }
                hasChanges = true;
            }

            // Update DisplayCaptureMethod
            if (settings.DisplayCaptureMethod != updatedSettings.DisplayCaptureMethod)
            {
                Log.Information($"DisplayCaptureMethod changed from '{settings.DisplayCaptureMethod}' to '{updatedSettings.DisplayCaptureMethod}'");
                settings.DisplayCaptureMethod = updatedSettings.DisplayCaptureMethod;
                hasChanges = true;
            }

            // Update EnableAi
            if (settings.EnableAi != updatedSettings.EnableAi)
            {
                Log.Information($"EnableAi changed from '{settings.EnableAi}' to '{updatedSettings.EnableAi}'");
                settings.EnableAi = updatedSettings.EnableAi;
                hasChanges = true;
            }

            // Update AutoGenerateHighlights
            if (settings.AutoGenerateHighlights != updatedSettings.AutoGenerateHighlights)
            {
                Log.Information($"AutoGenerateHighlights changed from '{settings.AutoGenerateHighlights}' to '{updatedSettings.AutoGenerateHighlights}'");
                settings.AutoGenerateHighlights = updatedSettings.AutoGenerateHighlights;
                hasChanges = true;
            }

            // Update ReceiveBetaUpdates
            if (settings.ReceiveBetaUpdates != updatedSettings.ReceiveBetaUpdates)
            {
                Log.Information($"ReceiveBetaUpdates changed from '{settings.ReceiveBetaUpdates}' to '{updatedSettings.ReceiveBetaUpdates}'");
                settings.ReceiveBetaUpdates = updatedSettings.ReceiveBetaUpdates;
                hasChanges = true;
                _ = Task.Run(UpdateService.UpdateAppIfNecessary);
                _ = Task.Run(UpdateService.GetReleaseNotes);
            }

            if (settings.AutoInstallUpdates != updatedSettings.AutoInstallUpdates)
            {
                Log.Information($"AutoInstallUpdates changed from '{settings.AutoInstallUpdates}' to '{updatedSettings.AutoInstallUpdates}'");
                settings.AutoInstallUpdates = updatedSettings.AutoInstallUpdates;
                hasChanges = true;
                if (settings.AutoInstallUpdates) _ = Task.Run(UpdateService.UpdateAppIfNecessary);
            }

            bool relaunchElevated = false;
            if (settings.RunAsAdmin != updatedSettings.RunAsAdmin)
            {
                Log.Information($"RunAsAdmin changed from '{settings.RunAsAdmin}' to '{updatedSettings.RunAsAdmin}'");
                settings.RunAsAdmin = updatedSettings.RunAsAdmin;
                hasChanges = true;
                relaunchElevated = settings.RunAsAdmin && !ElevationService.IsElevated;
                // Switch between the Startup-folder shortcut and the elevated task.
                StartupService.SetStartupStatus(settings.RunOnStartup);
            }

            // Update RunOnStartup
            if (settings.RunOnStartup != updatedSettings.RunOnStartup)
            {
                Log.Information($"RunOnStartup changed from '{settings.RunOnStartup}' to '{updatedSettings.RunOnStartup}'");
                settings.RunOnStartup = updatedSettings.RunOnStartup;
                hasChanges = true;
            }

            if (settings.AlwaysRecord != updatedSettings.AlwaysRecord)
            {
                Log.Information($"AlwaysRecord changed from '{settings.AlwaysRecord}' to '{updatedSettings.AlwaysRecord}'");
                settings.AlwaysRecord = updatedSettings.AlwaysRecord;
                hasChanges = true;

                if (settings.AlwaysRecord && OBSService.IsInitialized && AppState.Instance.Recording == null && AppState.Instance.PreRecording == null)
                {
                    _ = Task.Run(() => OBSService.StartRecording());
                }
            }

            // Update SelectedOBSVersion
            if (settings.SelectedOBSVersion != updatedSettings.SelectedOBSVersion)
            {
                Log.Information($"SelectedOBSVersion changed from '{settings.SelectedOBSVersion ?? "Automatic"}' to '{updatedSettings.SelectedOBSVersion ?? "Automatic"}'");
                settings.SelectedOBSVersion = updatedSettings.SelectedOBSVersion;
                hasChanges = true;

                // If we're changing OBS version, check if we need to download it
                if (OBSService.IsInitialized)
                {
                    _ = Task.Run(() => OBSService.CheckIfExistsOrDownloadAsync(true));
                }
            }

            // Update MenuItems
            if (updatedSettings.MenuItems != null)
            {
                bool menuItemsChanged = settings.MenuItems.Count != updatedSettings.MenuItems.Count ||
                    settings.MenuItems.Zip(updatedSettings.MenuItems, (a, b) => a.Id == b.Id && a.Visible == b.Visible).Any(eq => !eq);

                if (menuItemsChanged)
                {
                    Log.Information("MenuItems changed");
                    settings.MenuItems = updatedSettings.MenuItems;
                    hasChanges = true;
                }
            }

            // Update DefaultMenuItem
            if (!string.IsNullOrEmpty(updatedSettings.DefaultMenuItem) && settings.DefaultMenuItem != updatedSettings.DefaultMenuItem)
            {
                Log.Information($"DefaultMenuItem changed from '{settings.DefaultMenuItem}' to '{updatedSettings.DefaultMenuItem}'");
                settings.DefaultMenuItem = updatedSettings.DefaultMenuItem;
                hasChanges = true;
            }

            // Update Keybindings
            // Compare before assigning: updatedSettings holds every setting, so treating
            // keybindings as always-changed would save settings, rebroadcast them, and
            // re-register the global hotkeys on each unrelated update.
            if (updatedSettings.Keybindings != null &&
                !KeybindingsEqual(settings.Keybindings, updatedSettings.Keybindings))
            {
                Log.Information("Keybindings changed");
                settings.Keybindings = updatedSettings.Keybindings;
                KeybindCaptureService.RefreshKeybindingsCache();
                hasChanges = true;
            }

            // Only save settings and send to frontend if changes were actually made
            if (hasChanges)
            {
                Log.Information("Settings updated, saving changes");
                settings.EndBulkUpdateAndSaveSettings();

                if (relaunchElevated)
                {
                    if (ElevationService.TryRelaunchElevated())
                    {
                        Program.Exit();
                    }
                    else
                    {
                        // UAC declined: don't prompt again on every launch.
                        settings.RunAsAdmin = false;
                        SaveSettings();
                        await MessageService.SendSettingsToFrontend("Run as administrator declined");
                    }
                }
            }
            else
            {
                // End bulk update without saving if no changes were made
                settings._isBulkUpdating = false;
                Log.Information("No settings changes detected");
            }
        }

        private static bool KeybindingsEqual(List<Keybind> current, List<Keybind> updated)
        {
            if (ReferenceEquals(current, updated)) return true;
            if (current.Count != updated.Count) return false;

            for (int i = 0; i < current.Count; i++)
            {
                Keybind a = current[i];
                Keybind b = updated[i];
                if (a.Action != b.Action || a.Enabled != b.Enabled) return false;

                List<int> aKeys = a.Keys;
                List<int> bKeys = b.Keys;
                if (aKeys.Count != bKeys.Count) return false;
                for (int k = 0; k < aKeys.Count; k++)
                {
                    if (aKeys[k] != bKeys[k]) return false;
                }
            }

            return true;
        }

        private static readonly SemaphoreSlim LoadContentLock = new(1, 1);
        private static readonly TaskCompletionSource FirstContentLoad = new(TaskCreationOptions.RunContinuationsAsynchronously);

        /// <summary>Completes once the library was read for the first time after startup.</summary>
        public static Task ContentLoaded => FirstContentLoad.Task;

        /// <summary>
        /// Reads the library from disk. Runs off the caller's thread, since a cold disk takes seconds,
        /// and one load at a time, so a slower earlier load cannot overwrite a newer result.
        /// </summary>
        public static Task LoadContentFromFolderIntoState(bool sendToFrontend = true) => Task.Run(async () =>
        {
            await LoadContentLock.WaitAsync();
            try
            {
                // A rename or favorite saved during the load may be missing from it, so read again.
                for (int attempt = 0; attempt < 3; attempt++)
                {
                    int edits = ContentService.MetadataEdits;
                    await LoadContent(sendToFrontend);
                    if (edits == ContentService.MetadataEdits) break;
                }
            }
            finally
            {
                LoadContentLock.Release();
                FirstContentLoad.TrySetResult();
            }
        });

        private static async Task LoadContent(bool sendToFrontend)
        {
            var contentTypes = Enum.GetValues(typeof(Content.ContentType)).Cast<Content.ContentType>().ToArray();
            var content = new List<Content>();

            try
            {
                foreach (var contentType in contentTypes)
                {
                    string metadataPath = FolderNames.GetMetadataFolderPath(contentType);

                    if (!Directory.Exists(metadataPath))
                    {
                        continue;
                    }

                    // Get metadata files in the current folder
                    var metadataFiles = Directory.EnumerateFiles(metadataPath, "*.json", SearchOption.TopDirectoryOnly)
                                                 .Where(file => IsMetadataFile(file));

                    foreach (var metadataFilePath in metadataFiles)
                    {
                        var serializedMetadataFilePath = PathUtils.Normalize(metadataFilePath);
                        try
                        {
                            // Read and parse metadata
                            var metadataContent = await ReadMetadataText(serializedMetadataFilePath);
                            var metadata = JsonSerializer.Deserialize<Content>(metadataContent);

                            if (metadata == null || !File.Exists(metadata.FilePath))
                            {
                                Log.Warning($"Invalid or missing metadata for file: {serializedMetadataFilePath}");
                                continue;
                            }

                            // Update FileSizeKb if it is 0 (migration, remove this in the future)
                            if (metadata.FileSizeKb == 0)
                            {
                                Log.Information($"[MIGRATION] Adding FileSizeKb to {metadata.FilePath}");
                                var updatedMetadata = await ContentService.UpdateMetadataFile(metadataFilePath, c =>
                                {
                                    c.FileSizeKb = ContentService.GetFileSize(c.FilePath).sizeKb;
                                });

                                if (updatedMetadata != null)
                                {
                                    metadata = updatedMetadata;
                                }
                            }

                            content.Add(new Content
                            {
                                Type = metadata.Type,
                                Title = metadata.Title,
                                Game = metadata.Game,
                                Bookmarks = metadata.Bookmarks,
                                FileName = metadata.FileName,
                                FilePath = metadata.FilePath,
                                FileSize = metadata.FileSize,
                                FileSizeKb = metadata.FileSizeKb,
                                Duration = metadata.Duration,
                                CreatedAt = metadata.CreatedAt,
                                UploadId = metadata.UploadId,
                                IgdbId = metadata.IgdbId,
                                AudioTrackNames = metadata.AudioTrackNames,
                                IsImported = metadata.IsImported,
                                IsFavorite = metadata.IsFavorite
                            });
                        }
                        catch (Exception ex)
                        {
                            Log.Error($"Error processing metadata file '{serializedMetadataFilePath}': {ex.Message}");
                        }
                    }
                }

                // Sort videos by creation date descending
                content = content.OrderByDescending(v => v.CreatedAt).ToList();
            }
            catch (Exception ex)
            {
                Log.Error($"Error reading videos: {ex.Message}");
            }

            AppState.Instance.SetContent(content, sendToFrontend);

            // Update folder size in state
            Windows.Storage.StorageService.UpdateFolderSizeInState();
        }

        public static void GetPrimaryMonitorResolution(out uint boundsWidth, out uint boundsHeight)
        {
            // Try to get physical resolution (DPI-aware)
            if (DisplayService.GetPrimaryMonitorPhysicalResolution(out boundsWidth, out boundsHeight))
            {
                if (Screen.PrimaryScreen != null)
                {
                    Log.Information($"Physical resolution: {boundsWidth}x{boundsHeight} (logical: {Screen.PrimaryScreen.Bounds.Width}x{Screen.PrimaryScreen.Bounds.Height})");
                }
                return;
            }

            // Fallback to logical resolution
            if (Screen.PrimaryScreen != null)
            {
                boundsWidth = (uint)Screen.PrimaryScreen.Bounds.Width;
                boundsHeight = (uint)Screen.PrimaryScreen.Bounds.Height;
                Log.Warning("Using logical resolution as fallback");
            }
            else
            {
                boundsWidth = 1920;
                boundsHeight = 1080;
                Log.Warning("Primary screen not found, defaulting to 1920x1080");
            }
        }

        public static void GetResolution(string resolution, out uint width, out uint height)
        {
            switch (resolution)
            {
                case "720p":
                    width = 1280;
                    height = 720;
                    break;
                case "1080p":
                    width = 1920;
                    height = 1080;
                    break;
                case "1440p":
                    width = 2560;
                    height = 1440;
                    break;
                case "4K":
                    width = 3840;
                    height = 2160;
                    break;
                default:
                    // Default to 1080p if unknown
                    width = 1920;
                    height = 1080;
                    break;
            }
        }

        private static async Task<string> ReadMetadataText(string filePath)
        {
            for (int attempt = 1; ; attempt++)
            {
                try
                {
                    return await File.ReadAllTextAsync(filePath);
                }
                catch (Exception ex) when (attempt < 5 && ex is IOException or UnauthorizedAccessException)
                {
                    // Being replaced by a newer version right now. Giving up would drop the video
                    // from the library until the next load.
                    await Task.Delay(25);
                }
            }
        }

        private static bool IsMetadataFile(string filePath)
        {
            // Check if the file is a metadata file
            return Path.GetExtension(filePath).Equals(".json", StringComparison.OrdinalIgnoreCase) &&
                   !Path.GetFileName(filePath).StartsWith('.');
        }

        public static void SetAvailableOBSVersions(List<Core.Models.OBSVersion> versions)
        {
            if (versions == null || versions.Count == 0)
            {
                Log.Warning("Received empty OBS versions list");
                return;
            }

            Log.Information($"Setting {versions.Count} available OBS versions");
            AppState.Instance.AvailableOBSVersions = versions;

            // If the selected version is not in the list anymore, reset it to null (automatic)
            if (!string.IsNullOrEmpty(Settings.Instance.SelectedOBSVersion) &&
                !versions.Any(v => v.Version == Settings.Instance.SelectedOBSVersion))
            {
                Log.Warning($"Selected OBS version {Settings.Instance.SelectedOBSVersion} is no longer available, resetting to automatic");
                Settings.Instance.SelectedOBSVersion = null;
            }
        }

        /// <summary>
        /// Reconciles selected device settings with currently available devices.
        /// If a selected device's ID no longer exists but a device with a matching name is found,
        /// the selected device's ID is updated to the new ID. This handles cases where Windows
        /// assigns new IDs to devices after updates or hardware changes.
        /// </summary>
        public static void ReconcileDeviceSettings(List<DeviceSetting> selectedDevices, List<AudioDevice> availableDevices, string deviceType)
        {
            bool hasChanges = false;

            foreach (DeviceSetting selectedDevice in selectedDevices)
            {
                // "default" is a virtual device that always resolves at capture time — skip reconciliation
                if (selectedDevice.Id == "default")
                {
                    continue;
                }

                bool idExists = availableDevices.Any(d => d.Id == selectedDevice.Id);
                if (idExists)
                {
                    continue;
                }

                string savedNameNormalized = NormalizeDeviceName(selectedDevice.Name);

                // Prevent matching the same device multiple times if they have the same name
                HashSet<string> alreadyUsedIds = selectedDevices.Select(d => d.Id).ToHashSet();

                AudioDevice? matchingDevice = availableDevices
                    .Where(d => !alreadyUsedIds.Contains(d.Id) &&
                        NormalizeDeviceName(d.Name).Equals(savedNameNormalized, StringComparison.OrdinalIgnoreCase))
                    .OrderByDescending(d => d.IsDefault)
                    .FirstOrDefault();

                if (matchingDevice != null)
                {
                    Log.Information($"Reconciling {deviceType} device: '{selectedDevice.Name}' ID changed from '{selectedDevice.Id}' to '{matchingDevice.Id}'");
                    selectedDevice.Id = matchingDevice.Id;
                    selectedDevice.Name = matchingDevice.Name;
                    hasChanges = true;
                }
                else
                {
                    Log.Warning($"Saved {deviceType} device '{selectedDevice.Name}' (ID: {selectedDevice.Id}) not found in available devices");
                }
            }

            if (hasChanges)
            {
                SaveSettings();
            }
        }

        private static string NormalizeDeviceName(string name)
        {
            if (string.IsNullOrEmpty(name))
            {
                return string.Empty;
            }

            const string defaultSuffix = " (Default)";
            if (name.EndsWith(defaultSuffix, StringComparison.OrdinalIgnoreCase))
            {
                return name[..^defaultSuffix.Length];
            }

            return name;
        }

        public static void SelectDefaultDevices()
        {
            Settings.Instance.BeginBulkUpdate();
            Settings.Instance.InputDevices.Add(new DeviceSetting
            {
                Id = "default",
                Name = "Default Device",
                Volume = 1.0f
            });
            Settings.Instance.OutputDevices.Add(new DeviceSetting
            {
                Id = "default",
                Name = "Default Device",
                Volume = 1.0f
            });
            Settings.Instance.EndBulkUpdateAndSaveSettings();
            Log.Information("Auto-selected default input and output devices");
        }

        /// <summary>
        /// Migrates cache contents (metadata, thumbnails, waveforms) from the old folder to the new folder.
        /// </summary>
        public static async Task MigrateCacheFolder(string oldCacheFolder, string newCacheFolder)
        {
            if (string.IsNullOrEmpty(oldCacheFolder) || string.IsNullOrEmpty(newCacheFolder))
            {
                Log.Warning("Cannot migrate cache: old or new folder path is empty");
                return;
            }

            if (string.Equals(oldCacheFolder.Replace("/", "\\"), newCacheFolder.Replace("/", "\\"), StringComparison.OrdinalIgnoreCase))
            {
                Log.Information("Cache folder unchanged, no migration needed");
                return;
            }

            var foldersToMigrate = new[] { FolderNames.Metadata, FolderNames.Thumbnails, FolderNames.Waveforms };

            foreach (var folderName in foldersToMigrate)
            {
                string sourcePath = Path.Combine(oldCacheFolder.Replace("/", "\\"), folderName);
                string destPath = Path.Combine(newCacheFolder.Replace("/", "\\"), folderName);

                if (!Directory.Exists(sourcePath))
                {
                    Log.Information($"Source folder does not exist, skipping: {sourcePath}");
                    continue;
                }

                try
                {
                    // Create destination directory if it doesn't exist
                    Directory.CreateDirectory(destPath);

                    // Move all files and subdirectories. Paths are rebased on the relative
                    // part so a folder name that repeats inside the tree cannot be rewritten.
                    foreach (var dir in Directory.GetDirectories(sourcePath, "*", SearchOption.AllDirectories))
                    {
                        string targetDir = Path.Combine(destPath, Path.GetRelativePath(sourcePath, dir));
                        Directory.CreateDirectory(targetDir);
                    }

                    foreach (var file in Directory.GetFiles(sourcePath, "*", SearchOption.AllDirectories))
                    {
                        string targetFile = Path.Combine(destPath, Path.GetRelativePath(sourcePath, file));
                        if (File.Exists(targetFile))
                        {
                            Log.Warning("Cache migration kept existing destination file and left source untouched: {TargetFile}", targetFile);
                            continue;
                        }
                        File.Move(file, targetFile);
                    }

                    // Remove only directories that are actually empty. Source files that
                    // collided with valid destination data are deliberately preserved.
                    foreach (var directory in Directory.GetDirectories(sourcePath, "*", SearchOption.AllDirectories)
                                                       .OrderByDescending(path => path.Length))
                    {
                        if (!Directory.EnumerateFileSystemEntries(directory).Any())
                            Directory.Delete(directory);
                    }
                    if (!Directory.EnumerateFileSystemEntries(sourcePath).Any())
                        Directory.Delete(sourcePath);

                    Log.Information($"Completed conservative migration of {folderName} from {sourcePath} to {destPath}");
                }
                catch (Exception ex)
                {
                    Log.Error($"Error migrating {folderName}: {ex.Message}");
                }
            }

            // Reload content to update paths
            await LoadContentFromFolderIntoState();
            Log.Information("Cache migration completed");
        }
    }
}
