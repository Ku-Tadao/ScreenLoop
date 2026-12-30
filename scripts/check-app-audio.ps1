$ErrorActionPreference = 'Stop'
# Compile the real per-app audio resolver and OBS log filter in isolation; no app startup, no audio devices.
$checkDir = Join-Path ([IO.Path]::GetTempPath()) ('screenloop-app-audio-' + [guid]::NewGuid())
New-Item -ItemType Directory -Path $checkDir | Out-Null
$sourcePath = [Security.SecurityElement]::Escape((Join-Path $PSScriptRoot '../Backend/Windows/Audio/AppAudioResolver.cs'))
$filterPath = [Security.SecurityElement]::Escape((Join-Path $PSScriptRoot '../Backend/Recorder/LogRepeatFilter.cs'))
@"
<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net10.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup>
  <ItemGroup><Compile Include="$sourcePath" Link="AppAudioResolver.cs" /><Compile Include="$filterPath" Link="LogRepeatFilter.cs" /></ItemGroup>
</Project>
"@ | Set-Content (Join-Path $checkDir 'Check.csproj')
@'
using ScreenLoop.Backend.Recorder;
using ScreenLoop.Backend.Windows.Audio;

const int Own = 900;
// pid -> (parent, exe). 1 = explorer. 10 launcher -> 11 game. 20 plain app. 30 windowless service.
// 40 terminal-less background helper of 20. 900 us -> 901 our webview -> 902 its audio process.
// 50/51 two instances of one app. 60 chat app -> 61 browser it opened -> 62 the browser's audio process.
// 70 WebView2 app -> 71 its windowless WebView2 browser -> 72 the browser's audio process.
var procs = new Dictionary<int, (int, string)>
{
    [1] = (0, "explorer.exe"),
    [10] = (1, "launcher.exe"), [11] = (10, "game.exe"),
    [20] = (1, "app.exe"), [40] = (20, "helper.exe"),
    [30] = (1, "service.exe"),
    [50] = (1, "twin.exe"), [51] = (1, "twin.exe"),
    [Own] = (1, "ScreenLoop.exe"), [901] = (Own, "msedgewebview2.exe"), [902] = (901, "msedgewebview2.exe"),
    [60] = (1, "chat.exe"), [61] = (60, "browser.exe"), [62] = (61, "browser.exe"),
    [70] = (1, "webapp.exe"), [71] = (70, "msedgewebview2.exe"), [72] = (71, "msedgewebview2.exe"),
};
// playing: processes of already captured apps that have an audio session (default: all of them).
// expect: the processes to capture; namedBy: the process whose window names each (default: itself).
void Check(string what, int[] audio, int[] windowed, string[] capturedExes, int[] expect, int[]? playing = null,
    int[]? namedBy = null, (int, string)[]? capturedPids = null)
{
    var sessions = audio.Concat(playing ?? procs.Where(p => capturedExes.Contains(p.Value.Item2, StringComparer.OrdinalIgnoreCase)).Select(p => p.Key)).ToHashSet();
    var (capture, _) = AppAudioResolver.Resolve(audio, sessions, procs, windowed.ToHashSet(), capturedExes, capturedPids ?? [], Own);
    var got = capture.Select(c => $"{c.Pid}/{c.NamedBy}");
    var want = expect.Select((pid, i) => $"{pid}/{(namedBy ?? expect)[i]}");
    if (!got.SequenceEqual(want))
        throw new Exception($"{what}: expected [{string.Join(",", want)}], got [{string.Join(",", got)}]");
}

Check("plain app is captured itself", [20], [20], [], [20]);
Check("audio from a child is captured at its windowed parent", [40], [20], [], [20]);
Check("a browser opened from a chat app is captured itself, not at the chat app", [62], [60, 61], [], [61]);
Check("a browser opened from an already captured chat app still gets a source", [62], [60, 61], ["chat.exe"], [61]);
Check("a chat app whose browser is already captured still gets a source", [60], [60, 61], ["browser.exe"], [60], playing: [62]);
Check("a chat app is not added when its direct child already plays on its own source", [60], [60, 61], ["browser.exe"], [], playing: [61]);
Check("a game takes its launcher's source when the launcher has a window", [11], [10, 11], [], [10]);
Check("a game is captured itself when its launcher has no window", [11], [11], [], [11]);
Check("an app under an already captured launcher is covered", [11], [10, 11], ["launcher.exe"], []);
Check("a launcher above an already captured game is not added (it would double the game)", [10], [10, 11], ["game.exe"], []);
Check("launcher and game in one pass give one source", [11, 10], [10, 11], [], [10]);
Check("game first, launcher second in one pass still gives one source", [10, 11], [10, 11], [], [10]);
Check("an app without a window is not captured", [30], [], [], []);
Check("a WebView2 app's sound is captured at its webview by pid, named by the app", [72], [70], [], [71], namedBy: [70]);
Check("a webview already captured by pid is covered", [72], [70], [], [], capturedPids: [(71, "msedgewebview2.exe")]);
Check("a reused pid of another exe is not taken as captured", [72], [70], [], [71], namedBy: [70], capturedPids: [(71, "other.exe")]);
Check("the webview is still captured when the app itself has a source", [72], [70], ["webapp.exe"], [71], namedBy: [70]);
Check("our own audio is never captured", [902, 901, Own], [Own, 901], [], []);
Check("the shell is never captured", [1], [1], [], []);
Check("two instances of one exe give one source", [50, 51], [50, 51], [], [50]);
Check("an already captured exe is not captured again", [20], [20], ["APP.EXE"], []);

var (_, settled) = AppAudioResolver.Resolve([30, 20], new HashSet<int> { 30, 20 }, procs, new HashSet<int> { 20 }, [], [], Own);
if (settled.Contains(30) || !settled.Contains(20)) throw new Exception("windowless apps must stay unsettled so they are retried");

void Expect(string what, bool want, bool got) { if (want != got) throw new Exception($"{what}: expected {want}"); }
Expect("an app hidden in the tray keeps its source", true, AppAudioResolver.ShouldCapture(true, null, hooked: true, hasWindow: false));
Expect("a closed app loses its source", false, AppAudioResolver.ShouldCapture(true, null, hooked: false, hasWindow: false));
Expect("an app that is back gets its source again", true, AppAudioResolver.ShouldCapture(false, null, hooked: false, hasWindow: true));
Expect("a source that has not hooked yet is left alone", true, AppAudioResolver.ShouldCapture(true, null, hooked: false, hasWindow: true));
Expect("a source by pid stays while its process runs", true, AppAudioResolver.ShouldCapture(true, true, hooked: false, hasWindow: false));
Expect("a source by pid goes with its process", false, AppAudioResolver.ShouldCapture(true, false, hooked: false, hasWindow: true));
Expect("the first copy of an app keeps its name", true, AppAudioResolver.FirstFree("a", _ => false) == "a");
Expect("a third copy skips the names in use", true, AppAudioResolver.FirstFree("a", n => n is "a" or "a #2") == "a #3");
Expect("a running pid alone never brings a source back", false, AppAudioResolver.ShouldCapture(false, true, hooked: false, hasWindow: true));

var filter = new LogRepeatFilter();
var now = DateTime.UnixEpoch;
int logged = 0;
for (int i = 0; i < 20000; i++, now = now.AddSeconds(3)) // two sources retrying, interleaved
    foreach (string line in new[] { "retry a", "retry b" })
        if (filter.Filter(line, now) != null) logged++;
if (logged != 2 * (50 + 20)) throw new Exception($"repeated lines: {logged} of 40000 logged");
Expect("another line still gets through", true, filter.Filter("new", now) == "new");
Expect("a line that was quiet for a while starts over", true, filter.Filter("retry a", now.AddHours(1)) == "retry a");

Console.WriteLine("app audio resolver checks passed");
'@ | Set-Content (Join-Path $checkDir 'Program.cs')
try {
    dotnet run --project (Join-Path $checkDir 'Check.csproj')
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
    Remove-Item $checkDir -Recurse -Force
}
