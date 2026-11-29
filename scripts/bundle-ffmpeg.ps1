param(
    [Parameter(Mandatory)]
    [string]$Destination
)

$ErrorActionPreference = 'Stop'
$version = '9.1'
$digest = '1a86f2c8b51b4990ae9a0b0f8bd4f345f5c79389d293ac3fda128a58ec507b16'
$build = "ffmpeg-$version-full_build"
$archiveName = "$build.7z"
$work = Join-Path ([IO.Path]::GetTempPath()) ("screenloop-ffmpeg-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $work | Out-Null
$archive = Join-Path $work $archiveName

Invoke-WebRequest -Uri "https://github.com/GyanD/codexffmpeg/releases/download/$version/$archiveName" -OutFile $archive
if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $digest) {
    throw "FFmpeg download checksum mismatch."
}

tar -xf $archive -C $work "$build/bin/ffmpeg.exe" "$build/LICENSE" "$build/README.txt"
if ($LASTEXITCODE -ne 0) { throw "Could not extract FFmpeg and its license." }

$ffmpeg = Join-Path $work $build
Copy-Item -LiteralPath (Join-Path $ffmpeg 'bin/ffmpeg.exe') -Destination $Destination
Copy-Item -LiteralPath (Join-Path $ffmpeg 'LICENSE') -Destination (Join-Path $Destination 'FFmpeg-LICENSE.txt')
Copy-Item -LiteralPath (Join-Path $ffmpeg 'README.txt') -Destination (Join-Path $Destination 'FFmpeg-README.txt')
