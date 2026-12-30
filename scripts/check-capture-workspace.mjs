// Run with node scripts/check-capture-workspace.mjs. No backend or recording needed.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "../Frontend/node_modules/typescript/lib/typescript.js";

const state = { content: [], hasLoadedObs: true };
const connection = { isConnected: true };
const messages = [];
const sandbox = {
  exports: {},
  setTimeout() {},
  require(name) {
    if (name === "react/jsx-runtime") {
      const jsx = (type, props) => ({ type, props });
      return { jsx, jsxs: jsx };
    }
    if (name === "react")
      return {
        useEffect() {},
        useMemo: (fn) => fn(),
        useState: (value) => [
          typeof value === "function" ? value() : value,
          () => {},
        ],
      };
    if (name === "lucide-react") return {};
    if (name.endsWith("AppStateContext"))
      return { useAppState: () => state, useSystemAudioLevel: () => 0.7 };
    if (name.endsWith("SettingsContext"))
      return {
        useSettings: () => ({
          resolution: "1080p",
          frameRate: 60,
          replayBufferDuration: 90,
        }),
      };
    if (name.endsWith("SelectedMenuContext"))
      return { useSelectedMenu: () => ({ setSelectedMenu() {} }) };
    if (name.endsWith("SelectedVideoContext"))
      return { useSelectedVideo: () => ({ setSelectedVideo() {} }) };
    if (name.endsWith("WebSocketContext"))
      return { useWebSocketContext: () => connection };
    if (name.endsWith("Models/types")) return { KeybindAction: {} };
    if (name.endsWith("KeyNames")) return { shortcutFor: () => null };
    if (name.endsWith("useLocalHour")) return { useLocalHour: () => 0 };
    if (name.endsWith("ContentCard")) return { default: () => null };
    if (name.endsWith("MessageUtils"))
      return { sendMessageToBackend: (...args) => messages.push(args) };
    throw new Error(`Unexpected import: ${name}`);
  },
};
function load(path, context) {
  const source = readFileSync(
    new URL(`../Frontend/src/${path}`, import.meta.url),
    "utf8",
  );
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
load("Pages/replay-buffer.tsx", sandbox);

function render() {
  const nodes = [];
  function visit(node) {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== "object") return;
    nodes.push(node);
    if (typeof node.type === "function") return visit(node.type(node.props));
    visit(node.props?.children);
  }
  visit(sandbox.exports.default());
  return {
    save: nodes.find(
      (n) => n.type === "button" && n.props.children?.includes("Save Replay"),
    ),
    meter: nodes.find((n) => n.type === "meter"),
  };
}

assert.equal(
  render().save.props.disabled,
  true,
  "Idle capture cannot save a replay",
);
assert.equal(
  render().meter.props.value,
  0,
  "Idle audio must not display a stale level",
);
state.recording = {};
let view = render();
assert.equal(view.save.props.disabled, false);
assert.equal(view.meter.props.value, 0.7);
view.save.props.onClick();
assert.deepEqual(messages, [["SaveReplayBuffer"]]);
connection.isConnected = false;
assert.equal(
  render().save.props.disabled,
  true,
  "Disconnected capture cannot save",
);
assert.equal(
  render().meter.props.value,
  0,
  "Disconnected audio must not look live",
);
connection.isConnected = true;
state.hasLoadedObs = false;
assert.equal(
  render().save.props.disabled,
  true,
  "Capture engine must be ready",
);

// A State message always carries the whole library as new objects. Cards only skip rendering
// when an unchanged item keeps its identity.
const { reuseUnchangedContent } = load("Models/types.ts", {
  exports: {},
  require: () => ({}),
});
const clip = (fileName, title) => ({
  filePath: `C:/${fileName}.mp4`,
  fileName,
  title,
  bookmarks: [],
});
const library = [clip("a", "One"), clip("b", "Two")];
assert.equal(reuseUnchangedContent(library, structuredClone(library)), library);
const renamed = reuseUnchangedContent(library, [
  clip("a", "One"),
  clip("b", "Renamed"),
]);
assert.equal(renamed[0], library[0]);
assert.equal(renamed[1].title, "Renamed");
assert.equal(
  reuseUnchangedContent(library, [clip("b", "Two")]).length,
  1,
  "Deleted items must go",
);

// Library labels.
const { formatDuration, formatCreatedAt } = load("Utils/FileUtils.ts", {
  exports: {},
  Date,
  require: () => ({}),
});
assert.equal(formatDuration("00:02:03.4560000"), "02:03");
assert.equal(formatDuration("01:02:03"), "1:02:03");
assert.equal(formatDuration("broken"), "00:00");
const noon = new Date(2026, 0, 1, 12);
assert.match(
  formatCreatedAt(new Date(2026, 0, 1, 0, 5).toISOString(), noon),
  /^Today, /,
);
assert.match(
  formatCreatedAt(new Date(2025, 11, 31, 23, 55).toISOString(), noon),
  /^Yesterday, /,
);
assert.match(
  formatCreatedAt(new Date(2025, 11, 30).toISOString(), noon),
  /2025/,
);
assert.equal(formatCreatedAt("broken", noon), "");
console.log(
  "Capture workspace checks passed (capture states, library identity, and labels).",
);
