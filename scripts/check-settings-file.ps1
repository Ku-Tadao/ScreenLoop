$ErrorActionPreference = 'Stop'
# Compile the real settings file reader in isolation and check that a damaged, half-written or
# briefly locked file never looks like a first run while there is something to restore.
$checkDir = Join-Path ([IO.Path]::GetTempPath()) ('screenloop-settings-file-' + [guid]::NewGuid())
New-Item -ItemType Directory -Path $checkDir | Out-Null
$sourcePath = [Security.SecurityElement]::Escape((Join-Path $PSScriptRoot '../Backend/Services/SettingsFile.cs'))
$pathsPath = [Security.SecurityElement]::Escape((Join-Path $PSScriptRoot '../Backend/Shared/PathUtils.cs'))
@"
<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net10.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup>
  <ItemGroup><Compile Include="$sourcePath" Link="SettingsFile.cs" /><Compile Include="$pathsPath" Link="PathUtils.cs" /></ItemGroup>
</Project>
"@ | Set-Content (Join-Path $checkDir 'Check.csproj')
@'
using ScreenLoop.Backend.Services;

string file = Path.Combine(args[0], "settings.json"), backup = file + ".bak", corrupt = file + ".corrupt";
const string Good = """{"frameRate":60}""", Newer = """{"frameRate":30}""";
void Check(string what, string? expected, bool expectProblem)
{
    string? actual = SettingsFile.Read(file, out string? problem);
    if (actual != expected || (problem != null) != expectProblem)
        throw new Exception($"{what}: got {actual ?? "nothing"} ({problem ?? "no problem"})");
}

File.WriteAllText(file, Good);
Check("a good file", Good, false);
foreach (string damage in new[] { "", "{\"frameRate\":6", "\0\0\0\0", "null", "[]" })
{
    File.WriteAllText(file, damage);
    Check($"damaged file '{damage}'", Good, true);
    if (File.ReadAllText(corrupt) != damage) throw new Exception("the damaged file was not kept");
}
File.WriteAllText(file, Newer);
Check("a repaired file", Newer, false);
var held = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.None);
_ = Task.Delay(300).ContinueWith(_ => held.Dispose());
Check("a file held for a moment", Newer, false);
File.WriteAllText(file, "");
File.WriteAllText(backup, "");
Check("nothing usable", null, true);
Console.WriteLine("Settings file check passed");

namespace Serilog
{
    static class Log
    {
        public static void Warning(string message, params object?[] values) { }
        public static void Warning(Exception exception, string message, params object?[] values) { }
        public static void Error(Exception exception, string message, params object?[] values) { }
        public static void Error(string message, params object?[] values) { }
    }
}
'@ | Set-Content (Join-Path $checkDir 'Program.cs')

try {
    dotnet run --project (Join-Path $checkDir 'Check.csproj') -- $checkDir
    if ($LASTEXITCODE -ne 0) { throw 'Settings file check failed' }
} finally {
    Remove-Item -Recurse -Force $checkDir
}
