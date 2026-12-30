// Exercise the real clip and video settings event handlers without a browser or backend.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "../Frontend/node_modules/typescript/lib/typescript.js";

const compile = (name) =>
  ts.transpileModule(
    readFileSync(
      new URL(
        `../Frontend/src/Components/Settings/${name}.tsx`,
        import.meta.url,
      ),
      "utf8",
    ),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.ReactJSX,
      },
    },
  ).outputText;
const state = { gpuVendor: "Nvidia", hasLoadedObs: true, codecs: [] };
const sandbox = {
  exports: {},
  require(name) {
    if (name === "react/jsx-runtime")
      return {
        jsx: (type, props) => ({ type, props }),
        jsxs: (type, props) => ({ type, props }),
      };
    if (name === "./Rows")
      return {
        RadioGroup: "div",
        SettingRow: "div",
        SettingToggle: "div",
        SettingWarning: "div",
      };
    if (name === "./useDraftNumber")
      return { useDraftNumber: (current) => ({ current, number: {} }) };
    if (name.endsWith("DropdownSelect"))
      return { __esModule: true, default: "Dropdown" };
    if (name.endsWith("Models/types"))
      return {
        GpuVendor: {
          Nvidia: "Nvidia",
          AMD: "AMD",
          Intel: "Intel",
          Unknown: "Unknown",
        },
      };
    if (name.endsWith("AppStateContext")) return { useAppState: () => state };
    if (name.endsWith("MessageUtils")) return { sendMessageToBackend() {} };
    throw new Error(name);
  },
};
vm.runInNewContext(compile("ClipSettingsSection"), sandbox);
const ClipSection = sandbox.exports.default;
function render(overrides = {}, Section = ClipSection) {
  let updates;
  const settings = {
    clipQualityPreset: "custom",
    clipEncoder: "cpu",
    clipCodec: "h264",
    clipPreset: "veryfast",
    clipQualityCpu: 23,
    clipQualityGpu: 23,
    clipVideoBitrate: 0,
    ...overrides,
  };
  const tree = Section({
    settings,
    updateSettings: (value) => {
      updates = value;
    },
  });
  const controls = new Map();
  const visit = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(visit);
    if (node.type === "Dropdown")
      controls.set(node.props.ariaLabel, node.props);
    if (node.type === "button") controls.set("button", node.props);
    visit(node.props?.help);
    visit(node.props?.children);
  };
  visit(tree);
  return {
    controls,
    get updates() {
      return updates;
    },
  };
}
let view = render();
view.controls.get("Clip codec").onChange("av1");
assert.equal(
  view.updates.clipPreset,
  "svt-6",
  "NVIDIA hardware must not override CPU AV1 preset",
);
assert.equal(
  view.updates.clipVideoBitrate,
  undefined,
  "quality-based mode survives a codec change",
);
assert.equal(view.controls.get("Clip CPU quality").items.length, 52);
view = render({ clipVideoBitrate: 8000 });
view.controls.get("Clip codec").onChange("av1");
assert.equal(view.updates.clipVideoBitrate, 400);
state.hasLoadedObs = false;
view = render({
  clipCodec: "av1",
  clipPreset: "svt-6",
  clipQualityCpu: 63,
  clipVideoBitrate: 400,
});
assert.equal(
  view.controls.get("Clip codec").disabled,
  false,
  "CPU codecs do not depend on OBS",
);
assert.equal(view.controls.get("Clip CPU quality").items.length, 64);
assert.equal(
  view.controls.get("Clip CPU quality").disabled,
  true,
  "bitrate mode overrides CRF",
);
view.controls.get("Clip encoder").onChange("gpu");
assert.equal(
  view.updates.clipCodec,
  "h264",
  "unsupported GPU AV1 must not remain selected",
);
assert.equal(view.updates.clipQualityCpu, 51);
state.codecs = [
  { internalEncoderId: "obs_nvenc_av1_tex", isHardwareEncoder: true },
];
view = render({ clipCodec: "av1", clipPreset: "svt-6" });
view.controls.get("Clip encoder").onChange("gpu");
assert.equal(view.updates.clipCodec, "av1");
assert.equal(view.updates.clipPreset, "p4");
view = render({ clipEncoder: "gpu", clipCodec: "av1", clipPreset: "p4" });
view.controls.get("Clip encoder").onChange("cpu");
assert.equal(view.updates.clipPreset, "svt-6");
state.codecs = [{ internalEncoderId: "svt_av1", isHardwareEncoder: false }];
view = render({ clipEncoder: "gpu" });
assert.ok(
  !view.controls.get("Clip codec").items.some((item) => item.value === "av1"),
  "software AV1 is not evidence of GPU support",
);
// The bundled FFmpeg rejects NVENC's old preset names, so every codec gets p1-p7.
for (const clipCodec of ["h264", "h265", "av1"]) {
  view = render({ clipEncoder: "gpu", clipCodec, clipPreset: "p5" });
  assert.equal(
    view.controls
      .get("Clip encoder preset")
      .items.map((item) => item.value)
      .join(),
    "p1,p2,p3,p4,p5,p6,p7",
  );
}
view.controls.get("Clip codec").onChange("h264");
assert.equal(view.updates.clipPreset, undefined, "p5 stays valid after AV1");
view = render({ clipEncoder: "gpu", clipPreset: "hq" });
view.controls.get("Clip codec").onChange("h265");
assert.equal(view.updates.clipPreset, "p4", "an old preset is replaced");
view = render({ clipEncoder: "cpu" });
view.controls.get("Clip encoder").onChange("gpu");
assert.equal(view.updates.clipPreset, "p4");

// Recording settings.
// The block keeps its declarations apart from those of the clip section.
vm.runInNewContext(`{${compile("VideoSettingsSection")}}`, sandbox);
const VideoSection = sandbox.exports.default;
state.displays = [];
state.maxDisplayHeight = 1080;
const recording = {
  encoder: "gpu",
  codec: null,
  rateControl: "CQP",
  bitrate: 50000,
  maxBitrate: 10000,
  replayBufferDuration: 60,
  frameRate: 60,
};
view = render(recording, VideoSection);
assert.equal(
  view.controls.get("Encoder").disabled,
  true,
  "without a codec list the backend would keep the old codec",
);
view.controls.get("button").onClick();
assert.equal(view.updates.rateControl, "CBR");
assert.equal(
  view.updates.replayBufferMaxSize,
  Math.ceil(((50000 * 60) / 8000) * 1.15 + 32),
  "the buffer must fit the bitrate that is now used",
);
state.hasLoadedObs = true;
assert.equal(
  render(recording, VideoSection).controls.get("Encoder").disabled,
  false,
);

// Typed numbers: unusable text keeps the saved value, everything else is rounded and clamped.
const draftSandbox = {
  exports: {},
  require: () => ({ useState: () => [null, () => {}] }),
};
vm.runInNewContext(
  ts.transpileModule(
    readFileSync(
      new URL(
        "../Frontend/src/Components/Settings/useDraftNumber.ts",
        import.meta.url,
      ),
      "utf8",
    ),
    { compilerOptions: { module: ts.ModuleKind.CommonJS } },
  ).outputText,
  draftSandbox,
);
const { parseDraft } = draftSandbox.exports;
const seconds = { min: 5, max: 3600 };
for (const [text, expected] of [
  ["", null],
  ["  ", null],
  ["abc", null],
  ["Infinity", null],
  ["0", 5],
  ["-20", 5],
  ["1e9", 3600],
  ["29.6", 30],
  ["600", 600],
])
  assert.equal(parseDraft(text, seconds), expected, `draft "${text}"`);
assert.equal(parseDraft("0.42", { min: 0, max: 2, step: 0.02 }), 0.42);

console.log(
  "Settings regressions passed (CPU/GPU transitions, hardware availability, CRF ranges, bitrate mode, NVENC presets, buffer size, and number input limits).",
);
