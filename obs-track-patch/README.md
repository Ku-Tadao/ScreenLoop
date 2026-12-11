# OBS audio track limit patch

Stock OBS records at most 6 audio tracks. The files here are OBS rebuilt with that limit raised
to 24, so per-app audio can give every app its own track. ScreenLoop copies them over the stock
OBS files at startup (`OBSService.ApplyTrackLimitPatch`) when the installed `obs.dll` is exactly
the build named in `stock-obs.sha256`. Any other OBS version keeps the 6-track limit.

`33.0.3/` is for the `33.0.3` package from the OBS catalog (`33.0.3-segra`).

## Rebuilding (needed for every new OBS version)

1. Check out the OBS source for that version: tag `33.0.3` of `obsproject/obs-studio`, plus the
   four `libobs` fixes on the two `fix-*` branches of `Segergren/obs-studio`.
2. Apply `33.0.3.patch` (three lines in `libobs`).
3. Build `libobs`, `obs-ffmpeg` and `obs-outputs` (RelWithDebInfo, x64). The core module list
   compiled into `obs.dll` must be the same as in the stock `obs.dll`.
4. Copy the three DLLs here in the layout of the OBS package, and put the SHA-256 of the stock
   `obs.dll` in `stock-obs.sha256`.

OBS is GPL-2.0; `33.0.3.patch` is the complete source change for these binaries.
