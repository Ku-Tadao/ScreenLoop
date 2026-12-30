using System.Text;
using Serilog;

namespace ScreenLoop.Backend.Media
{
    /// <summary>
    /// Minimal ISO-BMFF (MP4) box reader used to extract the duration and the per-track
    /// audio names of ScreenLoop/OBS recordings. OBS writes each audio encoder's name into
    /// a custom `trak/udta/name` atom that FFmpeg's mov demuxer does not surface,
    /// so we walk the box tree ourselves.
    /// </summary>
    internal static class Mp4BoxReader
    {
        // The AAC encoder turns silence into packets of 6 bytes, and one of 23 every 256 packets.
        private const int LargestSilentPacket = 32;

        /// <summary>
        /// Returns the raw per-track names of the audio tracks in the file, in
        /// container order. An entry is null when the track has no `udta/name`
        /// atom, which lets callers fall back to other probes (e.g. ffmpeg's
        /// standard title/handler_name tags) before labeling. Tracks at the end that
        /// were reserved for an app but never got any sound are left out. Returns null
        /// when the file isn't parsable as ISO-BMFF, or when it contains fewer
        /// than two audio tracks.
        /// </summary>
        public static async Task<List<string?>?> ReadAudioTrackNamesAsync(string filePath)
        {
            if (await ReadInfoAsync(filePath) is not { AudioTrackNames: { Count: >= 2 } names } info) return null;
            // OBSService names a track without an app "Audio Track N".
            while (names.Count > 2 && info.SilentAudioTracks.Contains(names.Count - 1) && names[^1] == $"Audio Track {names.Count}")
                names.RemoveAt(names.Count - 1);
            return names;
        }

        /// <summary>
        /// Returns the duration, the raw name of every audio track and the indexes of the silent ones,
        /// or null when the file isn't parsable as ISO-BMFF. Duration is zero when the header doesn't
        /// hold it.
        /// </summary>
        public static async Task<(TimeSpan Duration, List<string?> AudioTrackNames, HashSet<int> SilentAudioTracks)?> ReadInfoAsync(string filePath)
        {
            try
            {
                await using var fs = new FileStream(
                    filePath,
                    FileMode.Open,
                    FileAccess.Read,
                    FileShare.Read,
                    bufferSize: 65536,
                    useAsync: true);

                byte[]? moov = await ReadTopLevelBoxPayloadAsync(fs, "moov");
                if (moov == null) return null;

                var rawNames = new List<string?>();
                var silentTracks = new HashSet<int>();
                ParseMoov(moov, rawNames, silentTracks);

                return (ReadDuration(moov), rawNames, silentTracks);
            }
            catch (Exception ex)
            {
                Log.Warning($"Mp4BoxReader failed for {filePath}: {ex.Message}");
                return null;
            }
        }

        // Scans top-level boxes and returns the payload bytes of the first box
        // matching `fourCc`, or null if not found. Handles both 32-bit and
        // 64-bit box sizes and the "extends to end-of-file" sentinel.
        private static async Task<byte[]?> ReadTopLevelBoxPayloadAsync(FileStream fs, string fourCc)
        {
            long fileSize = fs.Length;
            long pos = 0;
            byte[] header = new byte[16];

            while (pos + 8 <= fileSize)
            {
                fs.Position = pos;
                await fs.ReadExactlyAsync(header.AsMemory(0, 8));

                uint boxSize32 = ReadUInt32BE(header, 0);
                string type = Encoding.ASCII.GetString(header, 4, 4);

                long payloadStart;
                long totalBoxSize;
                if (boxSize32 == 1)
                {
                    await fs.ReadExactlyAsync(header.AsMemory(8, 8));
                    totalBoxSize = (long)ReadUInt64BE(header, 8);
                    payloadStart = pos + 16;
                }
                else if (boxSize32 == 0)
                {
                    totalBoxSize = fileSize - pos;
                    payloadStart = pos + 8;
                }
                else
                {
                    totalBoxSize = boxSize32;
                    payloadStart = pos + 8;
                }

                if (totalBoxSize < 8 || pos + totalBoxSize > fileSize) return null;

                if (type == fourCc)
                {
                    long payloadSize = (pos + totalBoxSize) - payloadStart;
                    if (payloadSize < 0 || payloadSize > int.MaxValue) return null;
                    byte[] payload = new byte[payloadSize];
                    fs.Position = payloadStart;
                    await fs.ReadExactlyAsync(payload);
                    return payload;
                }

                pos += totalBoxSize;
            }

            return null;
        }

        // Reads the presentation duration from `mvhd`.
        private static TimeSpan ReadDuration(byte[] moov)
        {
            double seconds = 0;
            foreach (var box in EnumerateBoxes(moov, 0, moov.Length))
            {
                // A fragmented file only counts its first samples in the header.
                if (box.Type == "mvex") return TimeSpan.Zero;

                // fullbox(4) + created + modified + timescale(4) + duration. Version 1 widens
                // both dates and the duration to 64 bits.
                if (box.Type != "mvhd" || box.PayloadLength < 32) continue;
                bool wide = moov[box.PayloadStart] == 1;
                int timescaleAt = box.PayloadStart + (wide ? 20 : 12);
                uint timescale = ReadUInt32BE(moov, timescaleAt);
                ulong duration = wide ? ReadUInt64BE(moov, timescaleAt + 4) : ReadUInt32BE(moov, timescaleAt + 4);
                bool unknown = duration == (wide ? ulong.MaxValue : uint.MaxValue);
                if (timescale != 0 && !unknown) seconds = (double)duration / timescale;
            }

            // Anything over a year is a damaged header; let ffmpeg decide instead.
            return seconds < TimeSpan.FromDays(365).TotalSeconds ? TimeSpan.FromSeconds(seconds) : TimeSpan.Zero;
        }

        // Walks `trak` boxes inside the moov payload and, for each audio trak,
        // appends its `udta/name` content (or null if absent) in container order.
        private static void ParseMoov(byte[] moov, List<string?> audioTrackNames, HashSet<int> silentTracks)
        {
            foreach (var trak in EnumerateBoxes(moov, 0, moov.Length))
            {
                if (trak.Type != "trak") continue;

                bool isAudio = false;
                bool isSilent = false;
                string? trackName = null;

                foreach (var child in EnumerateBoxes(moov, trak.PayloadStart, trak.PayloadLength))
                {
                    if (child.Type == "mdia")
                    {
                        foreach (var mdiaChild in EnumerateBoxes(moov, child.PayloadStart, child.PayloadLength))
                        {
                            // hdlr: fullbox(4) + pre_defined(4) + handler_type(4) + ...
                            if (mdiaChild.Type == "hdlr" && mdiaChild.PayloadLength >= 12)
                            {
                                string handlerType = Encoding.ASCII.GetString(moov, mdiaChild.PayloadStart + 8, 4);
                                isAudio = handlerType == "soun";
                            }
                            else if (mdiaChild.Type == "minf")
                            {
                                isSilent = HoldsOnlySilence(moov, mdiaChild);
                            }
                        }
                    }
                    else if (child.Type == "udta")
                    {
                        foreach (var udtaChild in EnumerateBoxes(moov, child.PayloadStart, child.PayloadLength))
                        {
                            if (udtaChild.Type != "name") continue;
                            int len = udtaChild.PayloadLength;
                            while (len > 0 && moov[udtaChild.PayloadStart + len - 1] == 0) len--;
                            if (len > 0)
                            {
                                trackName = Encoding.UTF8.GetString(moov, udtaChild.PayloadStart, len);
                            }
                            break;
                        }
                    }
                }

                if (isAudio)
                {
                    if (isSilent) silentTracks.Add(audioTrackNames.Count);
                    audioTrackNames.Add(trackName);
                }
            }
        }

        // Judges by the packet sizes in `minf/stbl/stsz`, so nothing has to be decoded. A fragmented
        // file (a recording cut off by a crash) lists no packets there and counts as not silent.
        private static bool HoldsOnlySilence(byte[] moov, BoxSpan minf)
        {
            foreach (var stbl in EnumerateBoxes(moov, minf.PayloadStart, minf.PayloadLength))
            {
                if (stbl.Type != "stbl") continue;
                foreach (var stsz in EnumerateBoxes(moov, stbl.PayloadStart, stbl.PayloadLength))
                {
                    // fullbox(4) + size shared by all packets(4), 0 when they differ + count(4) + sizes(4 each)
                    if (stsz.Type != "stsz" || stsz.PayloadLength < 12) continue;
                    uint sharedSize = ReadUInt32BE(moov, stsz.PayloadStart + 4);
                    uint count = ReadUInt32BE(moov, stsz.PayloadStart + 8);
                    if (count == 0) return false;
                    if (sharedSize != 0) return sharedSize <= LargestSilentPacket;
                    if (count > (stsz.PayloadLength - 12) / 4) return false;
                    for (int i = 0; i < count; i++)
                    {
                        if (ReadUInt32BE(moov, stsz.PayloadStart + 12 + i * 4) > LargestSilentPacket) return false;
                    }
                    return true;
                }
            }
            return false;
        }

        // Iterates direct children of a box region, yielding each child's
        // four-cc type and payload span.
        private static IEnumerable<BoxSpan> EnumerateBoxes(byte[] data, int start, int length)
        {
            int pos = start;
            int end = start + length;
            while (pos + 8 <= end)
            {
                uint boxSize32 = ReadUInt32BE(data, pos);
                string type = Encoding.ASCII.GetString(data, pos + 4, 4);

                int payloadStart;
                int totalSize;
                if (boxSize32 == 1)
                {
                    if (pos + 16 > end) yield break;
                    ulong large = ReadUInt64BE(data, pos + 8);
                    if (large > int.MaxValue) yield break;
                    totalSize = (int)large;
                    payloadStart = pos + 16;
                }
                else if (boxSize32 == 0)
                {
                    totalSize = end - pos;
                    payloadStart = pos + 8;
                }
                else
                {
                    totalSize = (int)boxSize32;
                    payloadStart = pos + 8;
                }

                // Widen before comparing: a box claiming a size near int.MaxValue would
                // otherwise overflow the bounds check and walk off the buffer.
                if (totalSize < 8 || (long)pos + totalSize > end) yield break;

                int payloadLength = (pos + totalSize) - payloadStart;
                if (payloadLength < 0) yield break;
                yield return new BoxSpan(type, payloadStart, payloadLength);
                pos += totalSize;
            }
        }

        private readonly record struct BoxSpan(string Type, int PayloadStart, int PayloadLength);

        private static uint ReadUInt32BE(byte[] buf, int offset)
        {
            return ((uint)buf[offset] << 24)
                 | ((uint)buf[offset + 1] << 16)
                 | ((uint)buf[offset + 2] << 8)
                 | buf[offset + 3];
        }

        private static ulong ReadUInt64BE(byte[] buf, int offset)
        {
            return ((ulong)ReadUInt32BE(buf, offset) << 32) | ReadUInt32BE(buf, offset + 4);
        }
    }
}
