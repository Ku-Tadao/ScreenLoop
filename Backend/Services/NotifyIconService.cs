namespace ScreenLoop.Backend.Services;

internal enum NotifyIconState
{
    Idle,
    Recording
}

internal static class NotifyIconService
{
    // Resources creates a new icon, and a new handle, on every access.
    private static readonly Icon IdleIcon = Properties.Resources.icon;
    private static readonly Icon RecordingIcon = Properties.Resources.iconRecording;
    private static readonly Lock Lock = new();
    private static NotifyIcon? _trayIcon;
    private static NotifyIconState _state = NotifyIconState.Idle;

    public static void Initialize(NotifyIcon trayIcon)
    {
        lock (Lock)
        {
            _trayIcon = trayIcon;
            // Recording can start before the tray icon exists.
            trayIcon.Icon = IconFor(_state);
            trayIcon.Visible = true;
        }
    }

    public static void SetNotifyIconStatus(NotifyIconState state)
    {
        lock (Lock)
        {
            _state = state;
            if (_trayIcon != null) _trayIcon.Icon = IconFor(state);
        }
    }

    /// <summary>Windows keeps showing the icon of a process that exits without hiding it.</summary>
    public static void Hide()
    {
        lock (Lock)
        {
            if (_trayIcon != null) _trayIcon.Visible = false;
        }
    }

    private static Icon IconFor(NotifyIconState state) => state switch
    {
        NotifyIconState.Idle => IdleIcon,
        NotifyIconState.Recording => RecordingIcon,
        _ => throw new ArgumentOutOfRangeException(nameof(state), state, null)
    };
}
