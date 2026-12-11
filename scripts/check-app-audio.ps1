$ErrorActionPreference = 'Stop'
# Compile the real per-app audio resolver in isolation; no app startup, no audio devices.
$checkDir = Join-Path ([IO.Path]::GetTempPath()) ('screenloop-app-audio-' + [guid]::NewGuid())
New-Item -ItemType Directory -Path $checkDir | Out-Null
$sourcePath = [Security.SecurityElement]::Escape((Join-Path $PSScriptRoot '../Backend/Windows/Audio/AppAudioResolver.cs'))
@"
<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net10.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>
  <ItemGroup><Compile Include="$sourcePath" Link="AppAudioResolver.cs" /></ItemGroup>
</Project>
"@ | Set-Content (Join-Path $checkDir 'Check.csproj')
@'
using ScreenLoop.Backend.Windows.Audio;

const int Own = 900;
// pid -> (parent, exe). 1 = explorer. 10 launcher -> 11 game. 20 plain app. 30 windowless service.
// 40 terminal-less background helper of 20. 900 us -> 901 our webview. 50/51 two instances of one app.
var procs = new Dictionary<int, (int, string)>
{
    [1] = (0, "explorer.exe"),
    [10] = (1, "launcher.exe"), [11] = (10, "game.exe"),
    [20] = (1, "app.exe"), [40] = (20, "helper.exe"),
    [30] = (1, "service.exe"),
    [50] = (1, "twin.exe"), [51] = (1, "twin.exe"),
    [Own] = (1, "ScreenLoop.exe"), [901] = (Own, "msedgewebview2.exe"),
};
void Check(string what, int[] audio, int[] windowed, string[] capturedExes, int[] expect)
{
    var (capture, _) = AppAudioResolver.Resolve(audio, procs, windowed.ToHashSet(), capturedExes, Own);
    if (!capture.SequenceEqual(expect))
        throw new Exception($"{what}: expected [{string.Join(",", expect)}], got [{string.Join(",", capture)}]");
}

Check("plain app is captured itself", [20], [20], [], [20]);
Check("audio from a child is captured at the topmost windowed ancestor", [40], [20], [], [20]);
Check("a game takes its launcher's source when the launcher has a window", [11], [10, 11], [], [10]);
Check("a game is captured itself when its launcher has no window", [11], [11], [], [11]);
Check("an app under an already captured launcher is covered", [11], [10, 11], ["launcher.exe"], []);
Check("a launcher above an already captured game is not added (it would double the game)", [10], [10, 11], ["game.exe"], []);
Check("launcher and game in one pass give one source", [11, 10], [10, 11], [], [10]);
Check("game first, launcher second in one pass still gives one source", [10, 11], [10, 11], [], [10]);
Check("an app without a window is not captured", [30], [], [], []);
Check("our own audio is never captured", [901, Own], [Own, 901], [], []);
Check("the shell is never captured", [1], [1], [], []);
Check("two instances of one exe give one source", [50, 51], [50, 51], [], [50]);
Check("an already captured exe is not captured again", [20], [20], ["APP.EXE"], []);

var (_, settled) = AppAudioResolver.Resolve([30, 20], procs, new HashSet<int> { 20 }, [], Own);
if (settled.Contains(30) || !settled.Contains(20)) throw new Exception("windowless apps must stay unsettled so they are retried");
Console.WriteLine("app audio resolver checks passed");
'@ | Set-Content (Join-Path $checkDir 'Program.cs')
try {
    dotnet run --project (Join-Path $checkDir 'Check.csproj')
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
    Remove-Item $checkDir -Recurse -Force
}
