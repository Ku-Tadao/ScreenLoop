using System.Text.RegularExpressions;
using ScreenLoop.Backend.Core.Models;
using static ScreenLoop.Backend.Utils.GeneralUtils;

namespace ScreenLoop.Backend.Media
{
    /// <summary>
    /// FFmpeg argument fragments shared by clip creation and compression, so both paths
    /// stay in sync when a preset, codec, or scaling option changes.
    /// </summary>
    internal static class EncodingArgs
    {
        public static string GetVideoCodecArgs(Settings settings, GpuVendor gpuVendor, int? videoKbps = null)
        {
            string codec = settings.ClipCodec.ToLowerInvariant();
            string preset = settings.ClipPreset.ToLowerInvariant();
            int configuredBitrate = videoKbps ?? settings.ClipVideoBitrate;
            bool targetBitrate = configuredBitrate > 0;
            string bitrate = targetBitrate ? $"-b:v {Math.Clamp(configuredBitrate, 100, 100000)}k" : "";
            int gpuQuality = Math.Clamp(settings.ClipQualityGpu, 0, 51);
            string hardwareCodec = codec switch { "av1" => "av1", "h265" => "hevc", _ => "h264" };

            if (settings.ClipEncoder.Equals("gpu", StringComparison.OrdinalIgnoreCase))
            {
                switch (gpuVendor)
                {
                    case GpuVendor.Nvidia:
                        // FFmpeg dropped the older names (hq, ll, lossless...), but saved settings can still hold them.
                        string[] nvencPresets = codec == "av1"
                            ? ["p1", "p2", "p3", "p4", "p5", "p6", "p7"]
                            : ["p1", "p2", "p3", "p4", "p5", "p6", "p7", "slow", "medium", "fast"];
                        if (!nvencPresets.Contains(preset)) preset = "p4";
                        return $"-c:v {hardwareCodec}_nvenc -preset {preset} -rc vbr " +
                            (targetBitrate ? bitrate : $"-cq {gpuQuality} -b:v 0");
                    case GpuVendor.AMD:
                        // 'quality' is a quality preset, not an AMF usage mode.
                        string mode = preset == "quality" ? "-usage transcoding -quality quality"
                            : $"-usage {(preset is "transcoding" or "lowlatency" or "ultralowlatency" ? preset : "transcoding")}";
                        return $"-c:v {hardwareCodec}_amf {mode} " +
                            (targetBitrate ? $"-rc vbr_peak {bitrate}" : $"-rc cqp -qp_i {gpuQuality} -qp_p {gpuQuality}");
                    case GpuVendor.Intel:
                        if (preset is not ("fast" or "medium" or "slow")) preset = "medium";
                        return $"-c:v {hardwareCodec}_qsv -preset {preset} " +
                            (targetBitrate ? bitrate : $"-global_quality {Math.Max(1, gpuQuality)}");
                }
            }

            // Unknown hardware falls back to the requested codec's software encoder.
            string cpuCodec = codec switch { "av1" => "libsvtav1", "h265" => "libx265", _ => "libx264" };
            string[] cpuPresets = ["ultrafast", "superfast", "veryfast", "faster", "fast", "medium", "slow", "slower", "veryslow"];
            preset = codec == "av1" ? MapSvtAv1Preset(preset).ToString()
                : cpuPresets.Contains(preset) ? preset : "veryfast";
            int cpuQuality = Math.Clamp(settings.ClipQualityCpu, 0, codec == "av1" ? 63 : 51);
            return $"-c:v {cpuCodec} -preset {preset} " + (targetBitrate ? bitrate : $"-crf {cpuQuality}");
        }

        /// <summary>
        /// Maps a UI preset name onto SVT-AV1's numeric preset scale (lower = slower/better).
        /// </summary>
        public static int MapSvtAv1Preset(string preset)
        {
            return preset.ToLowerInvariant() switch
            {
                "svt-4" => 4,
                "svt-5" => 5,
                "svt-6" => 6,
                "svt-7" => 7,
                "svt-8" => 8,
                "svt-9" => 9,
                "svt-10" => 10,
                "svt-11" => 11,
                "svt-12" => 12,
                "svt-13" => 13,
                "veryslow" => 2,
                "slower" => 3,
                "slow" => 4,
                "medium" => 6,
                "fast" => 8,
                "faster" => 9,
                "veryfast" => 10,
                "superfast" => 11,
                "ultrafast" => 12,
                _ => 8
            };
        }

        public static string GetAudioCodecArgs(Settings settings, int? audioKbps = null)
        {
            string codec = settings.ClipAudioCodec.Equals("opus", StringComparison.OrdinalIgnoreCase)
                ? "libopus"
                : "aac";

            return $"-c:a {codec} -b:a {GetAudioBitrate(settings, audioKbps)}";
        }

        public static string GetAudioBitrate(Settings settings, int? audioKbps) =>
            audioKbps is int kbps ? $"{kbps}k" : settings.ClipAudioQuality;

        /// <summary>
        /// Names the output audio tracks. The names can come from an imported video, so they are
        /// escaped to stay inside their quotes on the command line.
        /// </summary>
        public static string GetTrackTitleArgs(IEnumerable<string> names) =>
            string.Concat(names.Select((name, i) => $"-metadata:s:a:{i} title=\"{EscapeQuoted(name)}\" "));

        // Backslashes only need doubling in front of a quote, which includes the closing one.
        private static string EscapeQuoted(string value) =>
            Regex.Replace(Regex.Replace(value, @"(\\*)""", @"$1$1\"""), @"\\+\z", "$0$0");

        /// <summary>
        /// One line of an ffmpeg concat list. Inside its single quotes only the quote is special.
        /// </summary>
        public static string GetConcatLine(string path) => $"file '{path.Replace("'", "'\\''")}'";

        public static (int VideoKbps, int AudioKbps) GetClipBitrates(double totalKbps, int audioTracks, string audioQuality)
        {
            int preferredAudioKbps = int.TryParse(audioQuality.TrimEnd('k', 'K'), out int kbps) && kbps > 0
                ? Math.Max(16, kbps) : 128;
            int audioKbps = (int)Math.Clamp(totalKbps / 3 / audioTracks, 16, preferredAudioKbps);
            int videoKbps = (int)Math.Clamp(totalKbps - (double)audioKbps * audioTracks, 0, 100000);
            return (videoKbps, audioKbps);
        }

        /// <summary>
        /// Returns the scale filter for a clip resolution, or an empty string to keep the source size.
        /// </summary>
        public static string GetScaleFilter(string clipResolution)
        {
            return clipResolution.ToLowerInvariant() switch
            {
                "480p" => "scale=-2:480",
                "720p" => "scale=-2:720",
                "1080p" => "scale=-2:1080",
                "1440p" => "scale=-2:1440",
                "4k" => "scale=-2:2160",
                _ => ""
            };
        }
    }
}
