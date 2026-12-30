import { KeybindAction, type Settings } from '../Models/types';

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

export const formatKeys = (keys: number[]) => keys.map(getKeyName).join(' + ');

/** The keys the user has set for an action, or null when it is off or has none. */
export const shortcutFor = (settings: Settings, action: KeybindAction): string | null => {
  const binding = settings.keybindings?.find((b) => b.action === action);
  return binding?.enabled && binding.keys.length > 0 ? formatKeys(binding.keys) : null;
};
