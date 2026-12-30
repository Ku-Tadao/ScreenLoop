$ErrorActionPreference = 'Stop'
# Compile the real argument builder in isolation; no app startup or settings writes.
$checkDir = Join-Path ([IO.Path]::GetTempPath()) ('screenloop-encoding-' + [guid]::NewGuid())
New-Item -ItemType Directory -Path $checkDir | Out-Null
$sourcePath = [Security.SecurityElement]::Escape((Join-Path $PSScriptRoot '../Backend/Media/EncodingArgs.cs'))
$readerPath = [Security.SecurityElement]::Escape((Join-Path $PSScriptRoot '../Backend/Media/Mp4BoxReader.cs'))
@"
<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net10.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup>
  <ItemGroup><Compile Include="$sourcePath" Link="EncodingArgs.cs" /><Compile Include="$readerPath" Link="Mp4BoxReader.cs" /></ItemGroup>
</Project>
"@ | Set-Content (Join-Path $checkDir 'Check.csproj')
@'
using ScreenLoop.Backend.Media;
using ScreenLoop.Backend.Core.Models;
using static ScreenLoop.Backend.Utils.GeneralUtils;

var settings = new Settings { ClipCodec = "av1", ClipPreset = "svt-6", ClipEncoder = "cpu", ClipQualityCpu = 30 };
void Check(string expected) {
    var actual = EncodingArgs.GetVideoCodecArgs(settings, GpuVendor.Nvidia);
    if (actual != expected) throw new Exception($"Expected {expected}; got {actual}");
}
Check("-c:v libsvtav1 -preset 6 -crf 30");
settings.ClipEncoder = "gpu";
Check("-c:v av1_nvenc -preset p4 -rc vbr -cq 23 -b:v 0");
settings.ClipVideoBitrate = 800;
Check("-c:v av1_nvenc -preset p4 -rc vbr -b:v 800k");
foreach (var (codec, encoder) in new[] { ("h264", "h264"), ("h265", "hevc"), ("av1", "av1") })
foreach (var (preset, used) in new[] { ("hq", "p4"), ("losslesshp", "p4"), ("p7", "p7"), ("slow", codec == "av1" ? "p4" : "slow") }) {
    (settings.ClipCodec, settings.ClipPreset) = (codec, preset);
    Check($"-c:v {encoder}_nvenc -preset {used} -rc vbr -b:v 800k");
}
settings.ClipPreset = "quality";
var amd = EncodingArgs.GetVideoCodecArgs(settings, GpuVendor.AMD);
if (!amd.Contains("-usage transcoding -quality quality -rc vbr_peak -b:v 800k")) throw new Exception(amd);
settings.ClipVideoBitrate = 0;
var fallback = EncodingArgs.GetVideoCodecArgs(settings, GpuVendor.Unknown);
if (!fallback.StartsWith("-c:v libsvtav1 -preset 8 -crf 30")) throw new Exception(fallback);
settings.ClipEncoder = "cpu";
settings.ClipCodec = "h264";
settings.ClipQualityCpu = 63;
Check("-c:v libx264 -preset veryfast -crf 51");
var (videoKbps, audioKbps) = EncodingArgs.GetClipBitrates(2000, 3, "128k");
if ((videoKbps, audioKbps) != (1616, 128)) throw new Exception("The budget must include all audio tracks.");
if (EncodingArgs.GetVideoCodecArgs(settings, GpuVendor.Unknown, videoKbps) != "-c:v libx264 -preset veryfast -b:v 1616k")
    throw new Exception("The clip size budget must override the encoder's quality mode.");
if (EncodingArgs.GetClipBitrates(240, 3, "128k") != (162, 26))
    throw new Exception("A tight budget must reduce audio bitrate as well as video bitrate.");
if (EncodingArgs.GetClipBitrates(100, 3, "128k").VideoKbps >= 100)
    throw new Exception("An infeasible budget must stay below the video bitrate minimum.");
foreach (var codec in new[] { "h264", "h265", "av1" })
foreach (var vendor in Enum.GetValues<GpuVendor>()) {
    settings.ClipEncoder = "gpu";
    settings.ClipCodec = codec;
    settings.ClipPreset = "svt-6";
    var arguments = EncodingArgs.GetVideoCodecArgs(settings, vendor);
    if (arguments.Contains("svt-")) throw new Exception(arguments);
}
var titles = EncodingArgs.GetTrackTitleArgs(["Mic", "a \"b\\\" c\\d\\"]);
if (titles != "-metadata:s:a:0 title=\"Mic\" -metadata:s:a:1 title=\"a \\\"b\\\\\\\" c\\d\\\\\" ")
    throw new Exception($"A track name must not be able to leave its quotes: {titles}");
if (EncodingArgs.GetConcatLine(@"E:\Assassin's Creed\1.mp4") != @"file 'E:\Assassin'\''s Creed\1.mp4'")
    throw new Exception("A concat path must escape the quote and nothing else.");

// The duration in an MP4 header: 32-bit, 64-bit, unknown, and fragmented (not in the header).
static byte[] Num(ulong value, int size) => Enumerable.Range(0, size).Select(i => (byte)(value >> (8 * (size - 1 - i)))).ToArray();
static byte[] Box(string type, params byte[][] parts) {
    var payload = parts.SelectMany(p => p).ToArray();
    return [.. Num((ulong)payload.Length + 8, 4), .. System.Text.Encoding.ASCII.GetBytes(type), .. payload];
}
static byte[] Mvhd(int version, ulong duration) {
    int size = version == 1 ? 8 : 4;
    return Box("mvhd", [(byte)version, 0, 0, 0], new byte[size * 2], Num(1000, 4), Num(duration, size), new byte[80]);
}
foreach (var (moov, seconds) in new[] {
    (Box("moov", Mvhd(0, 90500)), 90.5), (Box("moov", Mvhd(1, 5_000_000_000)), 5_000_000d),
    (Box("moov", Mvhd(0, uint.MaxValue)), 0), (Box("moov", Mvhd(0, 90500), Box("mvex")), 0) }) {
    var path = Path.Combine(AppContext.BaseDirectory, "check.mp4");
    File.WriteAllBytes(path, [.. Box("ftyp", new byte[8]), .. moov]);
    var actual = (await Mp4BoxReader.ReadInfoAsync(path))?.Duration.TotalSeconds;
    if (actual != seconds) throw new Exception($"Expected a duration of {seconds}; got {actual}");
}

// Tracks reserved for an app that never came are left out; silent tracks before a used one, or of an app, stay.
static byte[] Trak(string name, params ulong[] packets) => Box("trak",
    Box("mdia", Box("hdlr", new byte[8], "soun"u8.ToArray(), new byte[12]),
        Box("minf", Box("stbl", Box("stsz", new byte[8], Num((ulong)packets.Length, 4), [.. packets.SelectMany(p => Num(p, 4))])))),
    Box("udta", Box("name", System.Text.Encoding.UTF8.GetBytes(name))));
foreach (var (traks, expected) in new[] {
    (new[] { Trak("Full Mix", 6, 900), Trak("Audio Track 2", 6, 23), Trak("Audio Track 3", 6, 400), Trak("Audio Track 4", 6, 23), Trak("Audio Track 5", 6) }, 3),
    ([Trak("Full Mix", 900), Trak("Audio Track 2", 6), Trak("Discord", 6, 23)], 3),
    ([Trak("Full Mix", 6), Trak("Audio Track 2", 6), Trak("Audio Track 3", 6)], 2),
    ([Trak("Full Mix", 900), Trak("Audio Track 2", 6), Trak("Audio Track 3")], 3) }) {
    var path = Path.Combine(AppContext.BaseDirectory, "check.mp4");
    File.WriteAllBytes(path, Box("moov", traks));
    var kept = await Mp4BoxReader.ReadAudioTrackNamesAsync(path);
    if (kept?.Count != expected) throw new Exception($"Expected {expected} audio tracks; got {kept?.Count}: {string.Join(", ", kept ?? [])}");
}
Console.WriteLine("Encoding regressions passed (CPU, NVIDIA, AMD, Intel, and unknown-hardware fallback).");

namespace ScreenLoop.Backend.Core.Models {
    public class Settings {
        public string ClipCodec { get; set; } = "h264";
        public string ClipEncoder { get; set; } = "cpu";
        public string ClipPreset { get; set; } = "veryfast";
        public int ClipVideoBitrate { get; set; }
        public int ClipQualityCpu { get; set; } = 23;
        public int ClipQualityGpu { get; set; } = 23;
        public string ClipAudioCodec { get; set; } = "aac";
        public string ClipAudioQuality { get; set; } = "128k";
    }
}
namespace Serilog {
    public static class Log { public static void Warning(string message) => Console.WriteLine(message); }
}
namespace ScreenLoop.Backend.Utils {
    public static class GeneralUtils {
        public enum GpuVendor { Unknown, Nvidia, AMD, Intel }
    }
}
'@ | Set-Content (Join-Path $checkDir 'Program.cs')
dotnet run --project (Join-Path $checkDir 'Check.csproj')
if ($LASTEXITCODE -ne 0) { throw 'Encoding regression check failed.' }
