$ErrorActionPreference = 'Stop'
# Compile the real state diff in isolation and check that merging what it sends, the way the
# frontend does, always ends in the backend's state.
$checkDir = Join-Path ([IO.Path]::GetTempPath()) ('screenloop-state-diff-' + [guid]::NewGuid())
New-Item -ItemType Directory -Path $checkDir | Out-Null
$sourcePath = [Security.SecurityElement]::Escape((Join-Path $PSScriptRoot '../Backend/App/StateDiff.cs'))
@"
<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net10.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup>
  <ItemGroup><Compile Include="$sourcePath" Link="StateDiff.cs" /></ItemGroup>
</Project>
"@ | Set-Content (Join-Path $checkDir 'Check.csproj')
@'
using ScreenLoop.Backend.App;
using System.Text.Json;

var ui = new Dictionary<string, JsonElement>();
JsonElement? sent = null;
void Send(string what, string json, params string[] expect)
{
    var state = JsonSerializer.Deserialize<JsonElement>(json);
    var changes = StateDiff.GetChanges(sent, state);
    if (!changes.Keys.SequenceEqual(expect))
        throw new Exception($"{what}: sent [{string.Join(", ", changes.Keys)}], expected [{string.Join(", ", expect)}]");
    foreach (var (name, value) in changes) ui[name] = value;
    foreach (var property in state.EnumerateObject().Where(p => p.Name != "systemAudioLevel"))
        if (!JsonElement.DeepEquals(ui[property.Name], property.Value)) throw new Exception($"{what}: the UI has an old {property.Name}");
    sent = state;
}

const string First = """{"recording":null,"content":[{"title":"a","bookmarks":[]}],"systemAudioLevel":0.1}""";
Send("a new connection gets everything", First, "recording", "content", "systemAudioLevel");
Send("nothing changed", First);
Send("the meter has its own message", """{"recording":null,"content":[{"title":"a","bookmarks":[]}],"systemAudioLevel":0.9}""");
Send("an item edited in place", """{"recording":null,"content":[{"title":"a","bookmarks":[1]}],"systemAudioLevel":0.9}""", "content");
Send("null to a value", """{"recording":{"game":"x"},"content":[{"title":"a","bookmarks":[1]}],"systemAudioLevel":0.9}""", "recording");
Send("a value back to null", """{"recording":null,"content":[{"title":"a","bookmarks":[1]}],"systemAudioLevel":0.9}""", "recording");
sent = null;
Send("a reconnect gets everything again", First, "recording", "content", "systemAudioLevel");
Console.WriteLine("State diff check passed");
'@ | Set-Content (Join-Path $checkDir 'Program.cs')

try {
    dotnet run --project (Join-Path $checkDir 'Check.csproj')
    if ($LASTEXITCODE -ne 0) { throw 'State diff check failed' }
} finally {
    Remove-Item -Recurse -Force $checkDir
}
