# CablesGL UI Wrapper — AI Recipe

This document tells an AI agent how to wrap any CablesGL patch in a custom sidebar UI. Drop this file (and the `_template/` directory) into a new project, export your cables patch, and ask Claude Code to build the interface.

## Architecture

```
User ↔ Custom UI (sidebar) ↔ Sidebar Op Ports ↔ Patch Internal Ops ↔ WebGL Canvas
```

Three layers, each independent:

1. **CablesGL Patch** — the visual core, exported as JSON + runtime JS files (`cables.js`, `ops.js`, `cgl.js`). Never modified.
2. **Sidebar Ops** — `Ops.Sidebar.*` ops inside the patch. These are the **data contract**. The patch author places them to expose controllable parameters. They have standardized port names (`Input`, `Value`, `Visible`, `Pressed Trigger`, etc.).
3. **Custom UI Overlay** — vanilla JS/CSS that replaces the native Cables Sidebar rendering. It reads/writes through Sidebar op ports. The native sidebar is hidden via CSS (`.sidebar-cables { display: none }`), but ops stay active.

## Workflow: Wrapping a New Patch

### Step 1: Parse the Patch JSON

Read the patch JSON file (located at `js/<PatchName>.json`). Extract the control surface:

```javascript
// Pseudocode for patch analysis
const patch = JSON.parse(patchJsonContent);
const sidebarOps = patch.ops.filter(op => op.objName.startsWith("Ops.Sidebar."));
```

For each Sidebar op, record:
- `id` — the op's unique ID (used in `CONTROL_GROUPS`)
- `objName` — the op type (determines UI control type)
- `portsIn` — port values contain configuration (label, min, max, step, default)

### Step 2: Map Op Types to UI Controls

| Cables Op (`objName`) | UI Control Type | Key Ports |
|---|---|---|
| `Ops.Sidebar.Slider_v3` | `slider` | `Input` (in), `Result` (out), `Min`, `Max`, `Step`, `Text` (label) |
| `Ops.Sidebar.NumberInput_v2` | `slider` | `Input` (in), `Result` (out), `Min`, `Max`, `Step` |
| `Ops.Sidebar.Toggle_v4` | `toggle` | `Input` (in), `Value` (out), `Text` (label) |
| `Ops.Sidebar.Button_v2` | `button` | `Pressed Trigger` (out, trigger), `Text` (label) |
| `Ops.Sidebar.DropDown_v2` | `select` | `Input` (in), `Result` (out), `Values` (options list) |
| `Ops.Sidebar.LocalFileToDataUrl` | `fileInput` | `Data URL`, `Filename`, `Num Files`, `File Changed` (trigger), `Accept Files` |
| `Ops.Sidebar.Group` | section grouping | `Text` (group title) |
| `Ops.Sidebar.Sidebar` | sidebar container | record ID for `.sidebar-cables` CSS hide |

### Step 3: Extract Control Parameters from `portsIn`

Each op's `portsIn` array contains objects with `name` and `value` fields:

```javascript
// Example: extracting slider config from a Slider_v3 op
const sliderOp = sidebarOps.find(op => op.objName === "Ops.Sidebar.Slider_v3");
const getPortValue = (op, portName) => {
  const port = op.portsIn.find(p => p.name === portName);
  return port ? port.value : undefined;
};

const config = {
  type: "slider",
  id: sliderOp.id,
  label: getPortValue(sliderOp, "Text") || "Untitled",
  portIn: "Input",
  portOut: "Result",
  min: getPortValue(sliderOp, "Min") ?? 0,
  max: getPortValue(sliderOp, "Max") ?? 1,
  step: getPortValue(sliderOp, "Step") ?? 0.01,
  default: getPortValue(sliderOp, "Default") ?? 0,
};
```

### Step 4: Trace Group Hierarchy

Sidebar ops are connected in a chain. Look at `portsIn` links to find which ops belong to which `Ops.Sidebar.Group`. Ops connected after a Group op belong to that section. Use the Group's `Text` port value as the section title.

### Step 5: Generate `CONTROL_GROUPS`

Build the declarative array that maps each Sidebar op to a control definition:

```javascript
const CONTROL_GROUPS = [
  {
    title: "Scene",          // from Ops.Sidebar.Group "Text" port
    controls: [
      { type: "slider", id: "abc123", label: "Speed", portIn: "Input", portOut: "Result", min: 0, max: 1, step: 0.01, default: 0.5 },
      { type: "toggle", id: "def456", label: "Wireframe", portIn: "Input", portOut: "Value", default: 0 },
      { type: "button", id: "ghi789", label: "Reset" },
    ],
  },
  // ... more groups
];
```

### Step 6: Generate Files

1. **Copy `_template/gui-template.js` to `js/gui.js`** — fill in `CONTROL_GROUPS` at the top with the discovered controls. Update `PRESET_GROUPS` with the group titles that should participate in presets.
2. **Copy `_template/gui-template.css` to `css/gui.css`** — update CSS custom properties for branding (accent color, etc.).
3. **Copy `_template/index-template.html` to `index.html`** — update the `patchFile` path, `<title>`, and ensure all cables JS files are listed in the correct load order.

### Step 7: Verify

Run through this checklist:

- [ ] All `Ops.Sidebar.*` ops in the patch JSON have corresponding entries in `CONTROL_GROUPS`
- [ ] `.sidebar-cables { display: none }` is in the HTML `<style>` block
- [ ] `patchFinishedLoading` calls `CablesGUI.init(patch)`
- [ ] Each control's `portIn`/`portOut` names match the actual port names in the patch JSON
- [ ] Canvas fills the space right of the 280px sidebar
- [ ] `window.resize` handler updates canvas via `_resizeCanvasForSidebar()`
- [ ] Buttons use `.trigger()` on the output port `"Pressed Trigger"` (not `.onTriggered()`)
- [ ] Port `"change"` callback signature is `(value, port)` — first arg is the value
- [ ] File inputs use `FileReader.readAsDataURL()` (not blob URLs)
- [ ] Presets save/load from localStorage correctly

## Control Type Reference

### `slider`

```javascript
{ type: "slider", id: "<opId>", label: "Speed", portIn: "Input", portOut: "Result", min: 0, max: 1, step: 0.01, default: 0.5 }
```

Wiring: `op.getPort("Input").set(value)` on user input. `op.getPort("Result").on("change", val => updateUI(val))` for sync. Skip UI update when `document.activeElement === sliderInput` (user is dragging).

### `toggle`

```javascript
{ type: "toggle", id: "<opId>", label: "Wireframe", portIn: "Input", portOut: "Value", default: 0 }
```

Optional: `inverted: true` — checkbox ON sends port value 0 (useful for "HD mode = lowres OFF"). `forceInitial: true` — override the patch default on startup.

### `button`

```javascript
{ type: "button", id: "<opId>", label: "Reset" }
```

Wiring: `op.getPort("Pressed Trigger").trigger()` on click. This is an OUTPUT trigger port.

### `select`

```javascript
{ type: "select", id: "<opId>", label: "Quality", portIn: "Input", portOut: "Result", default: "medium",
  options: [ { value: "low", label: "Low" }, { value: "medium", label: "Medium" }, { value: "high", label: "High" } ] }
```

### `fileInput`

```javascript
{ type: "fileInput", id: "<opId>", label: "Texture", accept: ".jpg,.png,.webp" }
```

Optional: `videoOpId: "<opId>"` — routes video files to a separate `LocalFileToDataUrl` op.

Wiring pipeline:
```javascript
op.getPort("Data URL").set(dataUrl);
op.getPort("Filename").set(filename);
op.getPort("Num Files").set(1);
op.getPort("File Changed").trigger();
```

### `xyPair` (composite — two sliders + 2D pad)

```javascript
{
  type: "xyPair", id: "xy_blur_zoom", label: "Blur / Zoom", xLabel: "Blur", yLabel: "Zoom",
  x: { opId: "<opIdX>", portIn: "Input", portOut: "Result", min: 0, max: 20, step: 0.001, default: 10 },
  y: { opId: "<opIdY>", portIn: "Input", portOut: "Result", min: -1, max: 4, step: 0.001, default: 1 },
}
```

Two separate ops, one per axis. The 2D pad maps mouse position to both axes. Individual sliders also provided for precise control.

### `orbitXY` (camera pan control)

```javascript
{
  type: "orbitXY", id: "<orbitOpId>", label: "Pan",
  xPort: "Rot X", yPort: "Rot Y",          // output ports (read current rotation)
  xIn: "initial axis x", yIn: "initial axis y",  // input ports (set normalized offsets 0-1)
  xDefault: 0.5, yDefault: 0.5,
}
```

Uses a single `Ops.Graphics.OrbitControls` op. The 2D pad sets normalized offsets; the patch converts to camera angles.

### `record` (video capture)

```javascript
{
  type: "record", id: "<mediaRecorderOpId>", label: "Record",
  portIn: "Input", portOut: "Value", default: 0,
  presetsSec: [5, 15, 30, 60], customMaxSec: 600,
}
```

### `fadeButton` (animated parameter transition)

```javascript
{
  type: "fadeButton", id: "fade_effect", label: "Fade In",
  durationMs: 5000,
  targets: [
    { ref: "xy_blur_zoom", axis: "x", from: 0 },   // ref = id of an xyPair control
    { ref: "xy_blur_zoom", axis: "y", from: -1 },
  ],
}
```

Animates parameters from `from` to their current value using cubic ease-in-out over `durationMs`.

### `mode3` (mutually exclusive radio group)

```javascript
{
  type: "mode3", id: "mode_selector", label: "Mode",
  visibilityOpId: "<opId>",       // op to watch for visibility
  color:   { opId: "<opId1>", portIn: "Input", portOut: "Value" },
  gradient: { opId: "<opId2>", portIn: "Input", portOut: "Value" },
  webcam:  { opId: "<opId3>", portIn: "Input", portOut: "Value" },  // optional 4th mode
}
```

Maps 3-4 toggle ops to a segmented control. Each mode sets a combination of on/off values across the ops.

## Gotchas

### Port change callback signature
`port.on("change", (value, port) => ...)` — first argument is the **new value**, second is the **Port object**. Using `!!secondArg` as a boolean test always returns true (Port is an object).

### Trigger port direction
Sidebar Button's `"Pressed Trigger"` is an **output** trigger port. Call `.trigger()` on it. Do NOT call `.onTriggered()` — that's for input trigger ports.

### Active element check for sliders
When the user is dragging a slider, don't update it from port change events — the values fight the user's drag. Check `document.activeElement !== inputEl` before syncing from port changes.

### Op IDs change on re-export
When a patch is re-exported from cables.gl, all op IDs may change. The `CONTROL_GROUPS` must be updated with the new IDs. Always re-run the patch JSON analysis after re-export.

### File input: DataURL only
`Ops.Sidebar.LocalFileToDataUrl` expects DataURL strings (`data:...`), not `blob:` URLs. Always use `FileReader.readAsDataURL()`. Blob URLs don't work across cables' internal worker context.

### Canvas sizing with sidebar
Cables' `glCanvasResizeToWindow: true` fills the entire viewport. With a sidebar, you must disable auto-resize and manually size the canvas to `window.innerWidth - SIDEBAR_W`:

```javascript
const SIDEBAR_W = 280;
cgl.autoReSize = false;
if (typeof cgl.setAutoResize === "function") cgl.setAutoResize(null);
const cw = Math.max(100, window.innerWidth - SIDEBAR_W);
const ch = Math.max(100, window.innerHeight);
cgl.setSize(cw, ch, false);
cgl.canvas.style.left = SIDEBAR_W + "px";
```

### forceInitial pattern
Some controls need to override the patch's default value on startup (e.g., forcing "Retina" mode off for performance). Set `forceInitial: true` in the control definition, and on init: `op.getPort(ctrl.portIn).set(ctrl.default ? 1 : 0)`.

### Visibility sync
Every Sidebar op has a `"Visible"` port. Watch it to grey out / disable controls when the patch hides them:

```javascript
const visPort = op.getPort("Visible");
visPort.on("change", (val) => {
  element.classList.toggle("cg-disabled", !val);
  element.querySelectorAll("input, button, select").forEach(el => el.disabled = !val);
});
```

### Preset dirty suppression
When applying a preset (setting many ports at once), suppress dirty-check listeners to avoid flickering "unsaved changes" indicators. Wrap in `this._suppressPresetDirty = true; try { ... } finally { this._suppressPresetDirty = false; }`.

## Template Files

- `_template/gui-template.js` — Full `CablesGUI` class with all control builders. Fill in `CONTROL_GROUPS` at the top.
- `_template/gui-template.css` — Glassmorphic CSS with CSS custom properties for theming.
- `_template/index-template.html` — HTML shell with canvas, script loading, and sidebar hide.

## Preset System

Controls in groups listed in `PRESET_GROUPS` participate in the preset system:
- **Read**: `_readCurrentValues()` reads port values for all preset-linked controls
- **Apply**: `_applyPreset(preset)` sets port values from a preset object
- **Save**: Custom presets saved to `localStorage` under `PRESETS_STORAGE_KEY`
- **Built-in**: Loaded from `presets-default.json`, with hardcoded fallback
- **Variations**: 100 randomly generated parameter combos, navigable with arrow keys

Preset value keys use the pattern:
- Simple controls: `"<opId>"` → value
- xyPair controls: `"<controlId>:x"` and `"<controlId>:y"` → values
- orbitXY controls: `"<opId>:<portName>"` → normalized value (0-1)

## Canvas Management

Two modes:
- **Window/Fill** (default): Canvas fills `viewport - sidebar_width`. Auto-resizes on window resize.
- **Fixed**: Canvas set to exact pixel dimensions based on aspect ratio + long edge. Centered in viewport.

Canvas state persisted in `localStorage` under `CANVAS_STORAGE_KEY`.
