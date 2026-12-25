import { useState, type KeyboardEvent } from 'react';
import { Settings as SettingsType, KeybindAction } from '../../Models/types';
import { SettingWarning } from './Rows';

interface KeybindingsSectionProps {
  settings: SettingsType;
  updateSettings: (updates: Partial<SettingsType>) => void;
}

const getKeyName = (keyCode: number): string => {
  // Function keys F1-F24
  if (keyCode >= 112 && keyCode <= 135) return `F${keyCode - 111}`;

  // Special keys
  const keyMap: Record<number, string> = {
    8: 'Backspace',
    9: 'Tab',
    13: 'Enter',
    16: 'Shift',
    17: 'Ctrl',
    18: 'Alt',
    19: 'Pause',
    20: 'Caps Lock',
    27: 'Esc',
    32: 'Space',
    33: 'PgUp',
    34: 'PgDn',
    35: 'End',
    36: 'Home',
    37: '←',
    38: '↑',
    39: '→',
    40: '↓',
    44: 'PrtSc',
    45: 'Insert',
    46: 'Delete',
    91: 'Win',
    106: 'Num *',
    107: 'Num +',
    109: 'Num -',
    110: 'Num .',
    111: 'Num /',
    144: 'Num Lock',
    145: 'Scroll Lock',
    186: ';',
    187: '=',
    188: ',',
    189: '-',
    190: '.',
    191: '/',
    192: '`',
    219: '[',
    220: '\\',
    221: ']',
    222: "'",
  };

  if (keyCode >= 48 && keyCode <= 57) return String.fromCharCode(keyCode); // 0-9
  if (keyCode >= 96 && keyCode <= 105) return `Num ${keyCode - 96}`;
  if (keyCode >= 65 && keyCode <= 90) return String.fromCharCode(keyCode); // A-Z

  return keyMap[keyCode] || `Key(${keyCode})`;
};

const getVirtualKeyCode = (e: KeyboardEvent): number => {
  const numpadMatch = /^Numpad([0-9])$/.exec(e.code);
  if (numpadMatch) return 96 + Number(numpadMatch[1]);

  const numpadOperationKeys: Record<string, number> = {
    NumpadMultiply: 106,
    NumpadAdd: 107,
    NumpadSubtract: 109,
    NumpadDecimal: 110,
    NumpadDivide: 111,
  };

  return numpadOperationKeys[e.code] ?? e.keyCode;
};

const getActionLabel = (action: KeybindAction): string => {
  switch (action) {
    case KeybindAction.CreateBookmark:
      return 'Create bookmark';
    case KeybindAction.SaveReplayBuffer:
      return 'Save replay buffer';
    case KeybindAction.ToggleRecording:
      return 'Start / stop full recording';
    case KeybindAction.TogglePreview:
      return 'Toggle recording preview';
    default:
      return action;
  }
};

const PRINT_SCREEN = 44;
// Windows keeps combinations with its own key for itself.
const isModifier = (key: number) => [16, 17, 18, 91, 92].includes(key);

const getHeldModifiers = (event: KeyboardEvent): number[] => [
  ...(event.ctrlKey ? [17] : []),
  ...(event.altKey ? [18] : []),
  ...(event.shiftKey ? [16] : []),
];

const formatKeys = (keys: number[]) => keys.map(getKeyName).join(' + ');

// Keys that put a character in a text field: space, digits, letters, numpad and punctuation.
const isTypingKey = (key: number) =>
  key === 32 || (key >= 48 && key <= 90) || (key >= 96 && key <= 111) || (key >= 186 && key <= 222);

export default function KeybindingsSection({ settings, updateSettings }: KeybindingsSectionProps) {
  const [capturing, setCapturing] = useState<number | null>(null);
  const [pressedKeys, setPressedKeys] = useState<number[]>([]);

  const updateKeybind = (index: number, change: Partial<(typeof settings.keybindings)[number]>) =>
    updateSettings({
      keybindings: settings.keybindings.map((keybind, i) =>
        i === index ? { ...keybind, ...change } : keybind,
      ),
    });

  const stopCapture = () => {
    setCapturing(null);
    setPressedKeys([]);
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (capturing === null) return;
    event.preventDefault();
    event.stopPropagation();
    // Letting go of Ctrl first makes the main key repeat without it.
    if (event.repeat) return;
    const key = getVirtualKeyCode(event);
    if (key === 27) stopCapture();
    else setPressedKeys([...getHeldModifiers(event), ...(isModifier(key) ? [] : [key])]);
  };

  const handleKeyUp = (event: KeyboardEvent) => {
    if (capturing === null) return;
    event.preventDefault();
    event.stopPropagation();
    const key = getVirtualKeyCode(event);
    // Windows sends no keydown for Print Screen.
    const keys = key === PRINT_SCREEN ? [...getHeldModifiers(event), key] : pressedKeys;
    if (!isModifier(key) && keys.includes(key)) {
      updateKeybind(capturing, { keys });
      stopCapture();
    } else if (keys.every(isModifier)) {
      setPressedKeys(getHeldModifiers(event));
    }
  };

  const getWarning = (index: number) => {
    const { keys, enabled } = settings.keybindings[index];
    if (!enabled) return null;
    const signature = [...keys].sort().join();
    const clash = settings.keybindings.find(
      (other, i) => i !== index && other.enabled && [...other.keys].sort().join() === signature,
    );
    if (clash)
      return `Also used for "${getActionLabel(clash.action)}". Give each action its own keys.`;
    if (keys.some(isTypingKey) && !keys.includes(17) && !keys.includes(18))
      return `${formatKeys(keys)} also triggers while you type. Add Ctrl or Alt.`;
    return null;
  };

  return (
    <section>
      <h3>Keyboard shortcuts</h3>
      <p className="setting-help">
        These work in every app. Select a shortcut and press the new keys. Esc cancels.
      </p>
      <div className="setting-rows">
        {settings.keybindings.map((keybind, index) => {
          const label = getActionLabel(keybind.action);
          const isCapturing = capturing === index;
          const warning = getWarning(index);
          return (
            <div key={index} className="setting-row setting-row-toggle">
              <label className="setting-label flex cursor-pointer items-center gap-3">
                <input
                  type="checkbox"
                  checked={keybind.enabled}
                  onChange={(e) => updateKeybind(index, { enabled: e.target.checked })}
                  className="checkbox checkbox-primary checkbox-sm"
                />
                {label}
              </label>
              <button
                type="button"
                className={`keybind-button ${isCapturing ? 'is-capturing' : ''} ${keybind.enabled ? '' : 'text-screen-muted'}`}
                aria-label={
                  isCapturing
                    ? undefined
                    : `Change shortcut for ${label}: ${formatKeys(keybind.keys)}`
                }
                onClick={() => {
                  if (isCapturing) stopCapture();
                  else {
                    setPressedKeys([]);
                    setCapturing(index);
                  }
                }}
                onKeyDown={handleKeyDown}
                onKeyUp={handleKeyUp}
                // Clicking elsewhere or switching windows cancels.
                onBlur={stopCapture}
              >
                {!isCapturing
                  ? formatKeys(keybind.keys) || 'Not set'
                  : pressedKeys.length === 0
                    ? 'Press keys…'
                    : `${formatKeys(pressedKeys)}${pressedKeys.every(isModifier) ? ' + …' : ''}`}
              </button>
              {isCapturing && pressedKeys.length > 0 && pressedKeys.every(isModifier) ? (
                <p className="setting-help setting-row-wide" role="status">
                  Add a key that is not Ctrl, Alt or Shift.
                </p>
              ) : (
                warning && <SettingWarning>{warning}</SettingWarning>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
