// Run with node scripts/check-library.mjs. No backend or recording needed.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "../Frontend/node_modules/typescript/lib/typescript.js";

const NOW = Date.UTC(2026, 0, 1, 12);
class FakeDate extends Date {
  constructor(...args) {
    super(...(args.length ? args : [NOW]));
  }
  static now() {
    return NOW;
  }
}
function load(path, modules = {}) {
  const source = readFileSync(
    new URL(`../Frontend/src/${path}`, import.meta.url),
    "utf8",
  );
  const context = {
    exports: {},
    Date: FakeDate,
    setTimeout() {},
    require(name) {
      const found = Object.keys(modules).find((key) => name.endsWith(key));
      assert.ok(found, `Unexpected import: ${name}`);
      return modules[found];
    },
  };
  vm.runInNewContext(
    ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.ReactJSX,
      },
    }).outputText,
    context,
  );
  return context.exports;
}

// The shortcut in the hints is the user's own, and is left out when it does nothing.
const types = load("Models/types.ts");
const keyNames = load("Utils/KeyNames.ts", { "Models/types": types });
const action = types.KeybindAction.SaveReplayBuffer;
const shortcut = (binding) =>
  keyNames.shortcutFor({ keybindings: [{ action, ...binding }] }, action);
assert.equal(shortcut({ enabled: true, keys: [18, 88] }), "Alt + X");
assert.equal(shortcut({ enabled: false, keys: [18, 88] }), null);
assert.equal(shortcut({ enabled: true, keys: [] }), null);

// The replay page must not promise more than the buffer holds.
const state = { content: [], hasLoadedObs: true };
const jsx = (type, props) => ({ type, props });
const { default: ReplayBuffer } = load("Pages/replay-buffer.tsx", {
  "react/jsx-runtime": { jsx, jsxs: jsx },
  react: {
    useEffect() {},
    useMemo: (fn) => fn(),
    useState: (value) => [
      typeof value === "function" ? value() : value,
      () => {},
    ],
  },
  "lucide-react": {},
  AppStateContext: { useAppState: () => state, useSystemAudioLevel: () => 0 },
  SettingsContext: { useSettings: () => ({ replayBufferDuration: 90 }) },
  SelectedMenuContext: { useSelectedMenu: () => ({}) },
  SelectedVideoContext: { useSelectedVideo: () => ({}) },
  WebSocketContext: { useWebSocketContext: () => ({ isConnected: true }) },
  ContentCard: { default: () => null },
  MessageUtils: {},
  "Models/types": types,
  "Utils/KeyNames": keyNames,
  "Utils/useLocalHour": { useLocalHour: () => NOW },
});
function text(node) {
  if (Array.isArray(node)) return node.map(text).join(" ");
  if (!node || typeof node !== "object")
    return typeof node === "boolean" ? "" : String(node ?? "");
  return text(
    typeof node.type === "function"
      ? node.type(node.props)
      : node.props?.children,
  );
}
const ago = (seconds) => new Date(NOW - seconds * 1000).toISOString();
assert.match(text(ReplayBuffer()), /Replay length 1 min 30 s/);
state.recording = { startTime: ago(65), endTime: null };
assert.match(text(ReplayBuffer()), /Kept so far, up to 1 min 30 s 1:05/);
state.recording.startTime = ago(500);
assert.match(text(ReplayBuffer()), /Kept and ready to save 1 min 30 s/);
state.recording.bufferStartTime = ago(9);
assert.match(
  text(ReplayBuffer()),
  /up to 1 min 30 s 0:09/,
  "A save empties the buffer",
);
console.log("Library checks passed (shortcut hints and kept replay time).");
