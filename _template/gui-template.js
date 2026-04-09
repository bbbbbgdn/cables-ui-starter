/**
 * CablesGUI — Custom control panel overlay for a cables.gl patch.
 *
 * INSTRUCTIONS FOR AI AGENT:
 * 1. Fill in CONTROL_GROUPS below with controls discovered from the patch JSON.
 * 2. Update PRESET_GROUPS with the group titles that should participate in presets.
 * 3. Update PANEL_TITLE with the tool's name.
 * 4. Optionally update BUILTIN_PRESETS_FALLBACK with initial presets.
 *
 * Port listeners: `port.on("change", (value, port) => …)` — first argument is
 * the new value, second is the Port instance (do NOT use `!!secondArg` as a boolean).
 */

// ─── Configuration (fill these in) ──────────────────────────────────

const PANEL_TITLE = "Control Panel"; // Change to your tool's name

const CONTROL_GROUPS = [
  // Example:
  // {
  //   title: "Scene",
  //   controls: [
  //     { type: "slider", id: "<opId>", label: "Speed", portIn: "Input", portOut: "Result", min: 0, max: 1, step: 0.01, default: 0.5 },
  //     { type: "toggle", id: "<opId>", label: "Wireframe", portIn: "Input", portOut: "Value", default: 0 },
  //     { type: "button", id: "<opId>", label: "Reset" },
  //   ],
  // },
];

// ─── Presets ─────────────────────────────────────────────────────────

/** Which groups participate in presets (match titles from CONTROL_GROUPS) */
const PRESET_GROUPS = [/* "Scene", "Visual Style" */];
const PRESETS_STORAGE_KEY = "cables-gui-presets";

const CANVAS_ASPECT_PRESETS = [
  { label: "16:9", w: 16, h: 9 },
  { label: "9:16", w: 9, h: 16 },
  { label: "1:1", w: 1, h: 1 },
  { label: "4:3", w: 4, h: 3 },
  { label: "3:4", w: 3, h: 4 },
  { label: "21:9", w: 21, h: 9 },
  { label: "2.39:1", w: 239, h: 100 },
];
const CANVAS_STORAGE_KEY = "cables-gui-canvas";
const CANVAS_LONG_EDGE_MIN = 320;
const CANVAS_LONG_EDGE_MAX = 7680;
const CANVAS_LONG_EDGE_DEFAULT = 1080;
/** Width (px) of the fixed left sidebar panel. Canvas fills the remaining space. */
const SIDEBAR_W = 280;

const CANVAS_LONG_EDGE_OPTIONS = [480, 640, 720, 1080, 1440, 1920, 2160, 3840, 4320, 7680].filter(
  (n) => n >= CANVAS_LONG_EDGE_MIN && n <= CANVAS_LONG_EDGE_MAX,
);

function loadCanvasStateFromStorage() {
  try {
    const raw = localStorage.getItem(CANVAS_STORAGE_KEY);
    if (!raw) return null;
    const o = JSON.parse(raw);
    if (o.mode !== "window" && o.mode !== "fixed") return null;
    if (typeof o.aw !== "number" || typeof o.ah !== "number" || o.aw < 1 || o.ah < 1) return null;
    if (typeof o.longEdge !== "number") return null;
    return {
      mode: o.mode,
      aw: o.aw,
      ah: o.ah,
      longEdge: Math.max(CANVAS_LONG_EDGE_MIN, Math.min(CANVAS_LONG_EDGE_MAX, Math.round(o.longEdge))),
    };
  } catch (_) {
    return null;
  }
}

function isPresetLinkedControl(groupTitle, control) {
  if (!PRESET_GROUPS.includes(groupTitle)) return false;
  if (control && control.preset === false) return false;
  return !!(control && (control.portOut || control.type === "orbitXY" || control.type === "xyPair"));
}

const _defaultValues = {};
CONTROL_GROUPS
  .filter((g) => PRESET_GROUPS.includes(g.title))
  .forEach((g) => {
    g.controls.forEach((c) => {
      if (!isPresetLinkedControl(g.title, c)) return;
      if (c.type === "xyPair") {
        _defaultValues[c.id + ":x"] = c.x.default;
        _defaultValues[c.id + ":y"] = c.y.default;
        return;
      }
      if (c.portOut && c.default !== undefined) {
        _defaultValues[c.id] = c.default;
      }
    });
  });

const BUILTIN_PRESETS_JSON_PATH = "presets-default.json";

const BUILTIN_PRESETS_FALLBACK = [
  {
    name: "Default",
    builtIn: true,
    values: { ..._defaultValues },
  },
];

let BUILTIN_PRESETS = BUILTIN_PRESETS_FALLBACK;

// ─── GUI builder ────────────────────────────────────────────────────

class CablesGUI {
  constructor(patch) {
    this.patch = patch;
    this._bindings = [];
    this._panel = null;
    this._record = null;
    this._activePresetName = null;
    this._presetsContent = null;
    this._presetAddBtn = null;
    this._isTransitioningPreset = false;
    this._variations = null;
    this._variationIdx = -1;
    this._variationKeyListenerAdded = false;
    this._variationCountEl = null;
    this._suppressPresetDirty = false;
    this._presetHintRaf = 0;
    this._builtinPresetsLoadPromise = null;
    this._canvasState = loadCanvasStateFromStorage() || {
      mode: "window",
      aw: 16,
      ah: 9,
      longEdge: CANVAS_LONG_EDGE_DEFAULT,
    };
    this._canvasUI = null;
    this._canvasResizeObs = null;
  }

  build() {
    this._panel = this._createPanel("cables-gui-panel", PANEL_TITLE, 0);

    this._buildPresetsSection(this._panel);

    CONTROL_GROUPS.forEach((group) => {
      this._addSection(this._panel, group.title, group.controls);
    });

    this._addCanvasSection(this._panel);

    document.body.appendChild(this._panel);

    window.addEventListener("resize", () => {
      requestAnimationFrame(() => {
        if (this._canvasState.mode === "fixed") {
          this._placeFixedCanvas();
        } else {
          const cgl = this._getCanvasContext();
          if (cgl) this._resizeCanvasForSidebar(cgl);
        }
        this._updateCanvasSizeDisplays();
      });
    });
    this._restoreCanvasPrefs();
    this._bindPresetDirtyListeners();
    this._setupCanvasDropIntercept();
  }

  // ── Canvas management ────────────────────────────────────────────

  _resizeCanvasForSidebar(cgl) {
    if (!cgl) return;
    const cw = Math.max(100, window.innerWidth - SIDEBAR_W);
    const ch = Math.max(100, window.innerHeight);
    if (typeof cgl.setSize === "function") cgl.setSize(cw, ch, false);
    if (cgl.canvas) cgl.canvas.style.left = `${SIDEBAR_W}px`;
  }

  _setupCanvasDropIntercept() {
    const canvasEl = document.getElementById("glcanvas");
    if (!canvasEl) return;
    canvasEl.addEventListener("dragover", (e) => {
      if (e.dataTransfer && e.dataTransfer.types && e.dataTransfer.types.includes("Files")) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    }, true);
    canvasEl.addEventListener("drop", (e) => {
      const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f && f.type && (f.type.startsWith("image/") || f.type.startsWith("video/"))) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (this._fileInputHandleFile) this._fileInputHandleFile(f);
      }
    }, true);
  }

  // ── Panel chrome ──────────────────────────────────────────────────

  _createPanel(id, title, leftPx) {
    const panel = document.createElement("div");
    panel.id = id;
    panel.className = "cg-panel";
    panel.style.left = leftPx + "px";
    panel.style.top = "0";
    panel.style.transform = "none";
    panel.innerHTML = `
      <div class="cg-titlebar">
        <span class="cg-title">${title}</span>
      </div>
      <div class="cg-body"></div>
    `;
    return panel;
  }

  _addSection(panel, title, controls, opts) {
    opts = opts || {};
    const body = panel.querySelector(".cg-body");
    const section = document.createElement("div");
    section.className = "cg-section";

    const header = document.createElement("div");
    header.className = "cg-section-header";
    const titleEl = document.createElement("span");
    titleEl.className = "cg-section-title";
    titleEl.textContent = title;
    header.appendChild(titleEl);

    const content = document.createElement("div");
    content.className = "cg-section-content";

    controls.forEach((ctrl) => {
      const row = this._buildControl(ctrl);
      if (row) {
        if (isPresetLinkedControl(title, ctrl)) {
          row.classList.add("cg-preset-linked");
        }
        const visId = ctrl.visibilityOpId || ctrl.id;
        if (visId) this._watchVisibility(visId, row);
        content.appendChild(row);
      }
    });

    section.appendChild(header);
    section.appendChild(content);
    body.appendChild(section);
  }

  _watchVisibility(opId, element, opts) {
    opts = opts || {};
    const op = this.patch.getOpById(opId);
    if (!op) return;
    const visPort = op.getPort("Visible");
    if (!visPort) return;
    const apply = (visible) => {
      element.classList.toggle("cg-disabled", !visible);
      element.querySelectorAll("input, button, select").forEach((el) => {
        el.disabled = !visible;
      });
      if (typeof opts.syncAfter === "function") opts.syncAfter(visible);
    };
    visPort.on("change", (val) => apply(!!val));
    const cur = visPort.get();
    if (cur !== undefined && cur !== null) apply(!!cur);
  }

  // ── Presets ─────────────────────────────────────────────────────

  _getPresetControls() {
    return CONTROL_GROUPS
      .flatMap((g) => g.controls.filter((c) => isPresetLinkedControl(g.title, c)));
  }

  _readCurrentValues() {
    const values = {};
    this._getPresetControls().forEach((ctrl) => {
      if (ctrl.type === "orbitXY") {
        const op = this.patch.getOpById(ctrl.id);
        if (!op) return;
        const xi = op.getPort(ctrl.xIn);
        const yi = op.getPort(ctrl.yIn);
        if (xi) values[ctrl.id + ":" + ctrl.xIn] = xi.get() ?? ctrl.xDefault;
        if (yi) values[ctrl.id + ":" + ctrl.yIn] = yi.get() ?? ctrl.yDefault;
        return;
      }
      if (ctrl.type === "xyPair") {
        const xOp = this.patch.getOpById(ctrl.x.opId);
        const yOp = this.patch.getOpById(ctrl.y.opId);
        const xOut = xOp ? xOp.getPort(ctrl.x.portOut) : null;
        const yOut = yOp ? yOp.getPort(ctrl.y.portOut) : null;
        if (xOut) values[ctrl.id + ":x"] = xOut.get() ?? ctrl.x.default;
        if (yOut) values[ctrl.id + ":y"] = yOut.get() ?? ctrl.y.default;
        return;
      }
      const op = this.patch.getOpById(ctrl.id);
      if (!op) return;
      const outPort = op.getPort(ctrl.portOut);
      if (outPort) {
        const v = outPort.get();
        values[ctrl.id] = v !== undefined && v !== null ? v : ctrl.default;
      }
    });
    return values;
  }

  _applyPreset(preset) {
    this._suppressPresetDirty = true;
    try {
      this._getPresetControls().forEach((ctrl) => {
        if (ctrl.type === "orbitXY") {
          const op = this.patch.getOpById(ctrl.id);
          if (!op) return;
          let vx = preset.values[ctrl.id + ":" + ctrl.xIn];
          let vy = preset.values[ctrl.id + ":" + ctrl.yIn];
          if (vx !== undefined) { const p = op.getPort(ctrl.xIn); if (p) p.set(vx); }
          if (vy !== undefined) { const p = op.getPort(ctrl.yIn); if (p) p.set(vy); }
          return;
        }
        if (ctrl.type === "xyPair") {
          const xVal = preset.values[ctrl.id + ":x"];
          const yVal = preset.values[ctrl.id + ":y"];
          const xOp = this.patch.getOpById(ctrl.x.opId);
          const yOp = this.patch.getOpById(ctrl.y.opId);
          if (xOp && xVal !== undefined) { const p = xOp.getPort(ctrl.x.portIn); if (p) p.set(xVal); }
          if (yOp && yVal !== undefined) { const p = yOp.getPort(ctrl.y.portIn); if (p) p.set(yVal); }
          return;
        }
        const op = this.patch.getOpById(ctrl.id);
        if (!op) return;
        const v = preset.values[ctrl.id];
        if (v === undefined) return;
        const port = op.getPort(ctrl.portIn);
        if (port) port.set(v);
      });
    } finally {
      this._suppressPresetDirty = false;
    }
    this._activePresetName = preset.name;
    this._renderPresetButtons();
  }

  _loadCustomPresets() {
    try {
      const raw = localStorage.getItem(PRESETS_STORAGE_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch (_) { return []; }
  }

  _saveCustomPreset(name) {
    const customs = this._loadCustomPresets();
    const existing = customs.findIndex((p) => p.name === name);
    const preset = { name, values: this._readCurrentValues() };
    if (existing >= 0) customs[existing] = preset;
    else customs.push(preset);
    try { localStorage.setItem(PRESETS_STORAGE_KEY, JSON.stringify(customs)); } catch (_) { /* quota */ }
    this._activePresetName = name;
    this._renderPresetButtons();
  }

  _deleteCustomPreset(name) {
    const customs = this._loadCustomPresets().filter((p) => p.name !== name);
    try { localStorage.setItem(PRESETS_STORAGE_KEY, JSON.stringify(customs)); } catch (_) { /* quota */ }
    if (this._activePresetName === name) this._activePresetName = null;
    this._renderPresetButtons();
  }

  _extractPresetList(parsed) {
    return Array.isArray(parsed) ? parsed : parsed && Array.isArray(parsed.customPresets) ? parsed.customPresets : null;
  }

  _sanitizePresetValues(values) {
    const out = {};
    const controls = this._getPresetControls();
    controls.forEach((ctrl) => {
      if (ctrl.type === "slider") {
        const v = values[ctrl.id];
        if (v === undefined) return;
        let n = Number(v);
        if (!Number.isFinite(n)) return;
        n = Math.max(ctrl.min, Math.min(ctrl.max, n));
        out[ctrl.id] = n;
        return;
      }
      if (ctrl.type === "xyPair") {
        const xk = ctrl.id + ":x";
        const yk = ctrl.id + ":y";
        if (values[xk] !== undefined) {
          let n = Number(values[xk]);
          if (Number.isFinite(n)) out[xk] = Math.max(ctrl.x.min, Math.min(ctrl.x.max, n));
        }
        if (values[yk] !== undefined) {
          let n = Number(values[yk]);
          if (Number.isFinite(n)) out[yk] = Math.max(ctrl.y.min, Math.min(ctrl.y.max, n));
        }
        return;
      }
      if (ctrl.type === "orbitXY") {
        const xKey = ctrl.id + ":" + ctrl.xIn;
        const yKey = ctrl.id + ":" + ctrl.yIn;
        if (values[xKey] !== undefined) {
          const n = Number(values[xKey]);
          if (Number.isFinite(n)) out[xKey] = Math.max(0, Math.min(1, n));
        }
        if (values[yKey] !== undefined) {
          const n = Number(values[yKey]);
          if (Number.isFinite(n)) out[yKey] = Math.max(0, Math.min(1, n));
        }
      }
    });
    return out;
  }

  _sanitizePresetList(list) {
    return list
      .filter((p) => p && typeof p.name === "string" && p.values && typeof p.values === "object")
      .map((p) => ({ name: p.name, values: this._sanitizePresetValues(p.values) }))
      .filter((p) => Object.keys(p.values).length > 0);
  }

  _loadBuiltinPresetsFromJson() {
    if (this._builtinPresetsLoadPromise) return this._builtinPresetsLoadPromise;
    this._builtinPresetsLoadPromise = (async () => {
      try {
        const res = await fetch(BUILTIN_PRESETS_JSON_PATH, { cache: "no-store" });
        if (!res.ok) return;
        const data = await res.json();
        const list = this._extractPresetList(data);
        if (!list) return;
        const mapped = this._sanitizePresetList(list).map((p) => ({ ...p, builtIn: true }));
        if (!mapped.length) return;
        BUILTIN_PRESETS = mapped;
        this._activePresetName = null;
        this._renderPresetButtons();
      } catch (_) {
        // Keep fallback
      }
    })();
    return this._builtinPresetsLoadPromise;
  }

  _applyRandomPresetOnLoad() {
    const all = [...BUILTIN_PRESETS, ...this._loadCustomPresets()];
    if (!all.length) return;
    const pick = all[Math.floor(Math.random() * all.length)];
    this._applyPreset(pick);
  }

  async _bootstrapPresets() {
    await this._loadBuiltinPresetsFromJson();
    this._applyRandomPresetOnLoad();
  }

  _isDirtyVsListedActivePreset() {
    if (this._isTransitioningPreset) return false;
    const n = this._activePresetName;
    if (!n) return false;
    const preset = [...BUILTIN_PRESETS, ...this._loadCustomPresets()].find((p) => p.name === n);
    if (!preset) return false;
    const ref = this._sanitizePresetValues(preset.values);
    const cur = this._sanitizePresetValues(this._readCurrentValues());
    const eps = 5e-4;
    for (const k of Object.keys(ref)) {
      const a = ref[k], b = cur[k];
      if (b === undefined) return true;
      const na = Number(a), nb = Number(b);
      if (Number.isFinite(na) && Number.isFinite(nb)) { if (Math.abs(na - nb) > eps) return true; }
      else if (a !== b) return true;
    }
    return false;
  }

  _updatePresetSaveHint() {
    const addBtn = this._presetAddBtn;
    if (!addBtn) return;
    addBtn.classList.toggle("cg-preset-save-hint", this._isDirtyVsListedActivePreset());
  }

  _schedulePresetSaveHintUpdate() {
    if (this._suppressPresetDirty || this._isTransitioningPreset) return;
    if (this._presetHintRaf) return;
    this._presetHintRaf = requestAnimationFrame(() => {
      this._presetHintRaf = 0;
      if (this._suppressPresetDirty || this._isTransitioningPreset) return;
      this._updatePresetSaveHint();
    });
  }

  _bindPresetDirtyListeners() {
    if (this._presetDirtyWired) return;
    this._presetDirtyWired = true;
    const tick = () => this._schedulePresetSaveHintUpdate();
    this._getPresetControls().forEach((ctrl) => {
      if (ctrl.type === "orbitXY") {
        const op = this.patch.getOpById(ctrl.id);
        if (!op) return;
        [ctrl.xIn, ctrl.yIn].forEach((pn) => {
          const p = op.getPort(pn);
          if (p) p.on("change", tick);
        });
        return;
      }
      if (ctrl.type === "xyPair") {
        const xOp = this.patch.getOpById(ctrl.x.opId);
        const yOp = this.patch.getOpById(ctrl.y.opId);
        if (xOp) { const p = xOp.getPort(ctrl.x.portIn); if (p) p.on("change", tick); }
        if (yOp) { const p = yOp.getPort(ctrl.y.portIn); if (p) p.on("change", tick); }
        return;
      }
      const op = this.patch.getOpById(ctrl.id);
      if (!op) return;
      const inPort = op.getPort(ctrl.portIn);
      const outPort = op.getPort(ctrl.portOut);
      if (inPort) inPort.on("change", tick);
      if (outPort) outPort.on("change", tick);
    });
  }

  _buildPresetsSection(panel) {
    const body = panel.querySelector(".cg-body");
    const section = document.createElement("div");
    section.className = "cg-section";

    const header = document.createElement("div");
    header.className = "cg-section-header";
    const titleEl = document.createElement("span");
    titleEl.className = "cg-section-title";
    titleEl.textContent = "Presets";
    header.appendChild(titleEl);

    const content = document.createElement("div");
    content.className = "cg-section-content";
    this._presetsContent = content;

    // Variations navigator
    const varRow = document.createElement("div");
    varRow.className = "cg-variation-row";

    const varLabel = document.createElement("span");
    varLabel.className = "cg-variation-label";
    varLabel.textContent = "Variations";

    const varHint = document.createElement("span");
    varHint.className = "cg-variation-hint";
    varHint.textContent = "keyboard \u2190 \u2192";

    const varPrev = document.createElement("button");
    varPrev.type = "button";
    varPrev.className = "cg-variation-btn";
    varPrev.textContent = "\u25C0";
    varPrev.title = "Previous variation";

    const varCounter = document.createElement("span");
    varCounter.className = "cg-variation-counter";
    varCounter.textContent = "\u2013 / 100";
    this._variationCountEl = varCounter;

    const varNext = document.createElement("button");
    varNext.type = "button";
    varNext.className = "cg-variation-btn";
    varNext.textContent = "\u25B6";
    varNext.title = "Next variation";

    const varRegen = document.createElement("button");
    varRegen.type = "button";
    varRegen.className = "cg-variation-btn cg-variation-regen";
    varRegen.textContent = "\u21BA";
    varRegen.title = "Regenerate all 100 variations";
    varRegen.addEventListener("click", () => {
      this._variations = null;
      this._variationIdx = -1;
      this._variationCountEl.textContent = "\u2013 / 100";
      this._ensureVariations();
      this._stepVariation(+1);
    });

    varPrev.addEventListener("click", () => this._stepVariation(-1));
    varNext.addEventListener("click", () => this._stepVariation(+1));

    varRow.appendChild(varLabel);
    varRow.appendChild(varHint);
    varRow.appendChild(varRegen);
    varRow.appendChild(varPrev);
    varRow.appendChild(varCounter);
    varRow.appendChild(varNext);
    content.appendChild(varRow);

    // Keyboard navigation
    if (!this._variationKeyListenerAdded) {
      this._variationKeyListenerAdded = true;
      document.addEventListener("keydown", (e) => {
        if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA")) return;
        if (e.key === "ArrowLeft")  { e.preventDefault(); this._stepVariation(-1); }
        if (e.key === "ArrowRight") { e.preventDefault(); this._stepVariation(+1); }
      });
    }

    // Save preset button
    const addRow = document.createElement("div");
    addRow.className = "cg-dev-preset-add-row";
    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "cg-preset-btn cg-preset-add";
    addBtn.textContent = "+";
    addBtn.title = "Save current layout as a new custom preset";
    addBtn.addEventListener("click", () => {
      const name = prompt("Preset name:");
      if (!name || !name.trim()) return;
      this._saveCustomPreset(name.trim());
    });
    const addLabel = document.createElement("span");
    addLabel.className = "cg-dev-preset-add-label";
    addLabel.textContent = "New preset";
    addRow.appendChild(addBtn);
    addRow.appendChild(addLabel);
    content.appendChild(addRow);

    this._presetAddBtn = addBtn;
    this._renderPresetButtons();

    section.appendChild(header);
    section.appendChild(content);
    body.appendChild(section);
  }

  _appendPresetGridItem(grid, preset, withDelete) {
    const item = document.createElement("div");
    item.className = "cg-preset-item";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "cg-preset-btn";
    if (this._activePresetName === preset.name) btn.classList.add("cg-active");
    btn.textContent = preset.name;
    btn.addEventListener("click", () => this._applyPreset(preset));
    item.appendChild(btn);
    if (withDelete) {
      const del = document.createElement("button");
      del.type = "button";
      del.className = "cg-preset-del";
      del.textContent = "\u2715";
      del.title = `Delete "${preset.name}"`;
      del.addEventListener("click", (e) => {
        e.stopPropagation();
        this._deleteCustomPreset(preset.name);
      });
      item.appendChild(del);
    }
    grid.appendChild(item);
  }

  _renderPresetButtons() {
    const content = this._presetsContent;
    if (!content) return;
    const varRow = content.querySelector(".cg-variation-row");
    const addRow = content.querySelector(".cg-dev-preset-add-row");
    Array.from(content.children).forEach((el) => {
      if (el !== varRow && el !== addRow) el.remove();
    });
    const grid = document.createElement("div");
    grid.className = "cg-preset-grid";
    BUILTIN_PRESETS.forEach((preset) => this._appendPresetGridItem(grid, preset, false));
    this._loadCustomPresets().forEach((preset) => this._appendPresetGridItem(grid, preset, true));
    content.appendChild(grid);
    this._updatePresetSaveHint();
  }

  // ── Canvas size ─────────────────────────────────────────────────

  _getCanvasContext() {
    const patch = this.patch;
    if (!patch) return null;
    if (patch.cgl && typeof patch.cgl.setSize === "function") return patch.cgl;
    if (typeof patch.setSize === "function") return patch;
    return null;
  }

  _getActualCanvasBackingDims() {
    const cgl = this._getCanvasContext();
    if (cgl && cgl.canvas) {
      const w = Number(cgl.canvas.width) || 0;
      const h = Number(cgl.canvas.height) || 0;
      if (w > 0 && h > 0) return { w, h };
    }
    return this._computeCanvasPixelDims();
  }

  _computeCanvasPixelDims() {
    const { aw, ah, longEdge } = this._canvasState;
    const L = Math.max(CANVAS_LONG_EDGE_MIN, Math.min(CANVAS_LONG_EDGE_MAX, Math.round(longEdge)));
    let w, h;
    if (aw >= ah) { w = L; h = Math.round((L * ah) / aw); }
    else { h = L; w = Math.round((L * aw) / ah); }
    w = Math.max(2, w); h = Math.max(2, h);
    if (w % 2) w -= 1;
    if (h % 2) h -= 1;
    return { w: Math.max(2, w), h: Math.max(2, h) };
  }

  _detachCanvasResizeObserver() {
    if (this._canvasResizeObs) { this._canvasResizeObs.disconnect(); this._canvasResizeObs = null; }
  }

  _saveCanvasPrefs() {
    try { localStorage.setItem(CANVAS_STORAGE_KEY, JSON.stringify(this._canvasState)); } catch (_) { /* quota */ }
  }

  _restoreCanvasPrefs() {
    this._applyCanvasLayout();
    if (this._canvasUI) this._syncCanvasUIFromState();
    this._updateCanvasSizeDisplays();
  }

  _placeFixedCanvas() {
    const cgl = this._getCanvasContext();
    if (!cgl || !cgl.canvas || this._canvasState.mode !== "fixed") return;
    const d = this._computeCanvasPixelDims();
    if (!d.w || !d.h) return;
    const canvasEl = cgl.canvas;
    canvasEl.style.width = `${d.w}px`;
    canvasEl.style.height = `${d.h}px`;
    const availW = Math.max(1, window.innerWidth - SIDEBAR_W);
    const leftOff = SIDEBAR_W + Math.max(0, Math.round((availW - d.w) / 2));
    canvasEl.style.left = `${leftOff}px`;
    canvasEl.style.top = `calc(50% - ${Math.round(d.h / 2)}px)`;
    canvasEl.style.right = "auto";
    canvasEl.style.bottom = "auto";
    canvasEl.style.transform = "";
  }

  _applyCanvasLayout() {
    const cgl = this._getCanvasContext();
    if (!cgl) return;

    const attachCanvasObserver = (canvasEl) => {
      this._detachCanvasResizeObserver();
      if (!canvasEl || typeof ResizeObserver === "undefined") return;
      this._canvasResizeObs = new ResizeObserver(() => {
        requestAnimationFrame(() => {
          if (this._canvasState.mode === "fixed") this._placeFixedCanvas();
          this._updateCanvasSizeDisplays();
        });
      });
      this._canvasResizeObs.observe(canvasEl);
    };

    if (this._canvasState.mode === "window") {
      document.body.style.overflow = "hidden";
      const canvasEl = cgl.canvas;
      if (canvasEl) {
        canvasEl.classList.remove("cg-gui-canvas-fixed");
        canvasEl.style.top = "";
        canvasEl.style.right = "";
        canvasEl.style.bottom = "";
        canvasEl.style.transform = "";
        canvasEl.style.width = "";
        canvasEl.style.height = "";
      }
      cgl.autoReSize = false;
      if (typeof cgl.setAutoResize === "function") cgl.setAutoResize(null);
      this._resizeCanvasForSidebar(cgl);
      attachCanvasObserver(canvasEl || null);
      requestAnimationFrame(() => this._updateCanvasSizeDisplays());
      return;
    }

    document.body.style.overflow = "auto";
    cgl.autoReSize = false;
    if (typeof cgl.setAutoResize === "function") cgl.setAutoResize(null);
    const { w, h } = this._computeCanvasPixelDims();
    cgl.setSize(w, h, false);
    const canvasEl = cgl.canvas;
    if (canvasEl) {
      canvasEl.classList.add("cg-gui-canvas-fixed");
      attachCanvasObserver(canvasEl);
      this._placeFixedCanvas();
      requestAnimationFrame(() => {
        if (this._canvasState.mode !== "fixed" || cgl.canvas !== canvasEl) return;
        document.body.style.overflow = "auto";
        this._placeFixedCanvas();
        this._updateCanvasSizeDisplays();
      });
    }
    this._updateCanvasSizeDisplays();
  }

  _updateCanvasSizeDisplays() {
    const { w, h } = this._getActualCanvasBackingDims();
    const line = w > 0 && h > 0 ? `${w} \u00d7 ${h} px` : `-- \u00d7 -- px`;
    const ui = this._canvasUI;
    if (ui && ui.exportDimsEl) ui.exportDimsEl.textContent = line;
  }

  _syncCanvasUIFromState() {
    const ui = this._canvasUI;
    if (!ui) return;
    const st = this._canvasState;
    ui.btnWindow.classList.toggle("cg-active", st.mode === "window");
    ui.btnFixed.classList.toggle("cg-active", st.mode === "fixed");
    ui.modeSeg.classList.toggle("cg-seg2-window", st.mode === "window");
    ui.modeSeg.classList.toggle("cg-seg2-fixed", st.mode === "fixed");
    ui.fixedBlock.style.display = st.mode === "fixed" ? "" : "none";
    ui.fixedBlock.classList.toggle("cg-disabled", st.mode === "window");
    ui.fixedBlock.querySelectorAll("input, button, select").forEach((el) => {
      el.disabled = st.mode === "window";
    });
    const presetIdx = CANVAS_LONG_EDGE_OPTIONS.indexOf(st.longEdge);
    if (presetIdx >= 0) {
      ui.edgeSelect.value = String(st.longEdge);
      ui.edgeCustomInput.style.display = "none";
      ui.edgeCustomSuffix.style.display = "none";
    } else {
      ui.edgeSelect.value = "custom";
      ui.edgeCustomInput.style.display = "";
      ui.edgeCustomSuffix.style.display = "";
      ui.edgeCustomInput.value = String(st.longEdge);
    }
    this._updateCanvasSizeDisplays();
    ui.aspectBtns.forEach((btn) => {
      const aw = Number(btn.dataset.aw);
      const ah = Number(btn.dataset.ah);
      btn.classList.toggle("cg-active", st.aw === aw && st.ah === ah);
    });
  }

  _setCanvasMode(mode) { this._canvasState.mode = mode; this._saveCanvasPrefs(); this._applyCanvasLayout(); this._syncCanvasUIFromState(); }
  _setCanvasAspect(aw, ah) { this._canvasState.aw = aw; this._canvasState.ah = ah; this._saveCanvasPrefs(); this._applyCanvasLayout(); this._syncCanvasUIFromState(); }
  _setCanvasLongEdge(v) {
    this._canvasState.longEdge = Math.max(CANVAS_LONG_EDGE_MIN, Math.min(CANVAS_LONG_EDGE_MAX, Math.round(Number(v))));
    this._saveCanvasPrefs(); this._applyCanvasLayout(); this._syncCanvasUIFromState();
  }

  _addCanvasSection(panel) {
    const body = panel.querySelector(".cg-body");
    const section = document.createElement("div");
    section.className = "cg-section";
    const header = document.createElement("div");
    header.className = "cg-section-header";
    const titleEl = document.createElement("span");
    titleEl.className = "cg-section-title";
    titleEl.textContent = "Canvas";
    header.appendChild(titleEl);
    const content = document.createElement("div");
    content.className = "cg-section-content";

    const exportRow = document.createElement("div");
    exportRow.className = "cg-canvas-export-row";
    const exportLab = document.createElement("span");
    exportLab.className = "cg-canvas-subtitle cg-canvas-export-label";
    exportLab.textContent = "Export resolution";
    const exportDimsEl = document.createElement("span");
    exportDimsEl.className = "cg-canvas-export-dims";
    exportDimsEl.textContent = "-- \u00d7 -- px";
    exportRow.appendChild(exportLab);
    exportRow.appendChild(exportDimsEl);
    content.appendChild(exportRow);

    const modeSeg = document.createElement("div");
    modeSeg.className = "cg-seg2 cg-seg2-window";
    const modePill = document.createElement("span");
    modePill.className = "cg-seg2-pill";
    modeSeg.appendChild(modePill);
    const btnWindow = document.createElement("button");
    btnWindow.type = "button";
    btnWindow.className = "cg-seg2-btn";
    btnWindow.textContent = "Fill";
    btnWindow.addEventListener("click", () => this._setCanvasMode("window"));
    const btnFixed = document.createElement("button");
    btnFixed.type = "button";
    btnFixed.className = "cg-seg2-btn";
    btnFixed.textContent = "Fixed";
    btnFixed.addEventListener("click", () => this._setCanvasMode("fixed"));
    modeSeg.appendChild(btnWindow);
    modeSeg.appendChild(btnFixed);
    content.appendChild(modeSeg);

    const fixedBlock = document.createElement("div");
    fixedBlock.className = "cg-canvas-fixed";

    const aspectLabel = document.createElement("div");
    aspectLabel.className = "cg-canvas-subtitle";
    aspectLabel.textContent = "Aspect ratio";
    fixedBlock.appendChild(aspectLabel);

    const aspectGrid = document.createElement("div");
    aspectGrid.className = "cg-canvas-aspect-grid";
    const aspectBtns = [];
    const ASPECT_BTN_MAX_W = 62;
    const ASPECT_BTN_MAX_H = 46;
    CANVAS_ASPECT_PRESETS.forEach((p) => {
      const item = document.createElement("div");
      item.className = "cg-aspect-item";
      const b = document.createElement("button");
      b.type = "button";
      b.className = "cg-canvas-aspect-btn";
      b.dataset.aw = String(p.w);
      b.dataset.ah = String(p.h);
      const r = p.w / p.h;
      let bw, bh;
      if (r >= 1) { bw = Math.min(ASPECT_BTN_MAX_W, ASPECT_BTN_MAX_H * r); bh = bw / r; }
      else { bh = Math.min(ASPECT_BTN_MAX_H, ASPECT_BTN_MAX_W / r); bw = bh * r; }
      b.style.width = `${Math.round(bw * 100) / 100}px`;
      b.style.height = `${Math.round(bh * 100) / 100}px`;
      b.title = p.label;
      const lab = document.createElement("span");
      lab.className = "cg-aspect-label";
      lab.textContent = p.label;
      b.addEventListener("click", () => this._setCanvasAspect(p.w, p.h));
      item.appendChild(b);
      item.appendChild(lab);
      aspectGrid.appendChild(item);
      aspectBtns.push(b);
    });
    fixedBlock.appendChild(aspectGrid);

    const edgeHeader = document.createElement("div");
    edgeHeader.className = "cg-slider-header";
    edgeHeader.style.marginTop = "8px";
    const edgeLab = document.createElement("span");
    edgeLab.className = "cg-label cg-canvas-subtitle";
    edgeLab.textContent = "Long edge (px)";
    edgeHeader.appendChild(edgeLab);
    fixedBlock.appendChild(edgeHeader);

    const edgeRow = document.createElement("div");
    edgeRow.className = "cg-canvas-edge-row";
    const edgeSelect = document.createElement("select");
    edgeSelect.className = "cg-canvas-edge-select";
    CANVAS_LONG_EDGE_OPTIONS.forEach((n) => {
      const opt = document.createElement("option");
      opt.value = String(n);
      opt.textContent = `${n}px`;
      edgeSelect.appendChild(opt);
    });
    const edgeCustomOpt = document.createElement("option");
    edgeCustomOpt.value = "custom";
    edgeCustomOpt.textContent = "Custom";
    edgeSelect.appendChild(edgeCustomOpt);

    const edgeCustomInput = document.createElement("input");
    edgeCustomInput.type = "number";
    edgeCustomInput.className = "cg-canvas-edge-custom";
    edgeCustomInput.min = String(CANVAS_LONG_EDGE_MIN);
    edgeCustomInput.max = String(CANVAS_LONG_EDGE_MAX);
    edgeCustomInput.step = "2";

    const edgeCustomSuffix = document.createElement("span");
    edgeCustomSuffix.className = "cg-canvas-edge-custom-suffix";
    edgeCustomSuffix.textContent = "px";

    const syncEdgeCustomVisibility = () => {
      const isCustom = edgeSelect.value === "custom";
      edgeCustomInput.style.display = isCustom ? "" : "none";
      edgeCustomSuffix.style.display = isCustom ? "" : "none";
    };
    edgeSelect.addEventListener("change", () => {
      if (edgeSelect.value === "custom") { edgeCustomInput.value = String(this._canvasState.longEdge); syncEdgeCustomVisibility(); return; }
      this._setCanvasLongEdge(edgeSelect.value);
    });
    edgeCustomInput.addEventListener("change", () => this._setCanvasLongEdge(edgeCustomInput.value));
    edgeCustomInput.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); this._setCanvasLongEdge(edgeCustomInput.value); } });

    edgeRow.appendChild(edgeSelect);
    edgeRow.appendChild(edgeCustomInput);
    edgeRow.appendChild(edgeCustomSuffix);
    fixedBlock.appendChild(edgeRow);
    syncEdgeCustomVisibility();
    content.appendChild(fixedBlock);

    section.appendChild(header);
    section.appendChild(content);
    body.appendChild(section);
    this._canvasUI = { section, fixedBlock, modeSeg, exportDimsEl, btnWindow, btnFixed, edgeSelect, edgeCustomInput, edgeCustomSuffix, aspectBtns };
    this._syncCanvasUIFromState();
  }

  // ── Control builders ──────────────────────────────────────────────

  _buildControl(ctrl) {
    switch (ctrl.type) {
      case "slider": return this._buildSlider(ctrl);
      case "select": return this._buildSelectControl(ctrl);
      case "mode3": return this._buildMode3(ctrl);
      case "toggle": return this._buildToggle(ctrl);
      case "record": return this._buildRecord(ctrl);
      case "button": return this._buildButton(ctrl);
      case "fileInput": return this._buildFileInput(ctrl);
      case "xyPair": return this._buildXYPair(ctrl);
      case "orbitXY": return this._buildOrbitXY(ctrl);
      case "fadeButton": return this._buildFadeButton(ctrl);
      default: return null;
    }
  }

  _buildSlider(ctrl) {
    const row = document.createElement("div");
    row.className = "cg-row";
    const label = document.createElement("label");
    label.className = "cg-label";
    label.textContent = ctrl.label;
    const valueSpan = document.createElement("span");
    valueSpan.className = "cg-value";

    const _step = Number(ctrl.step) || 0;
    const _dec = _step >= 1 ? 0 : _step >= 0.1 ? 1 : _step >= 0.01 ? 2 : _step >= 0.001 ? 3 : 5;
    const _fmt = (n) => Number(n).toFixed(_dec);

    const input = document.createElement("input");
    input.type = "range";
    input.className = "cg-slider";
    input.min = ctrl.min;
    input.max = ctrl.max;
    input.step = ctrl.step;
    input.value = ctrl.default;
    valueSpan.textContent = _fmt(ctrl.default);

    const op = this.patch.getOpById(ctrl.id);

    input.addEventListener("input", () => {
      const v = parseFloat(input.value);
      valueSpan.textContent = _fmt(v);
      if (op) { const port = op.getPort(ctrl.portIn); if (port) port.set(v); }
      this._schedulePresetSaveHintUpdate();
    });

    if (op) {
      const outPort = ctrl.portOut ? op.getPort(ctrl.portOut) : null;
      if (outPort) {
        outPort.on("change", (val) => {
          if (document.activeElement !== input) {
            const n = Number(val);
            if (Number.isFinite(n)) { input.value = String(n); valueSpan.textContent = _fmt(n); }
          }
        });
        const cur = outPort.get();
        if (cur !== undefined && cur !== null) { input.value = cur; valueSpan.textContent = _fmt(Number(cur)); }
      }
    }

    const header = document.createElement("div");
    header.className = "cg-slider-header";
    header.appendChild(label);
    header.appendChild(valueSpan);
    row.appendChild(header);
    row.appendChild(input);
    return row;
  }

  _buildSelectControl(ctrl) {
    const row = document.createElement("div");
    row.className = "cg-row";
    const label = document.createElement("label");
    label.className = "cg-label";
    label.textContent = ctrl.label;
    const sel = document.createElement("select");
    sel.className = "cg-select-control";
    (ctrl.options || []).forEach((opt) => {
      const o = document.createElement("option");
      o.value = opt.value;
      o.textContent = opt.label ?? opt.value;
      if (opt.value === ctrl.default) o.selected = true;
      sel.appendChild(o);
    });
    const op = this.patch.getOpById(ctrl.id);
    sel.addEventListener("change", () => {
      if (op) { const port = op.getPort(ctrl.portIn); if (port) port.set(sel.value); }
    });
    if (op) {
      const outPort = ctrl.portOut ? op.getPort(ctrl.portOut) : null;
      if (outPort) {
        outPort.on("change", (val) => { if (String(val) !== sel.value) sel.value = String(val); });
        const cur = outPort.get();
        if (cur !== undefined && cur !== null) sel.value = String(cur);
      }
    }
    const inner = document.createElement("div");
    inner.className = "cg-row-inner cg-select-row";
    inner.appendChild(label);
    inner.appendChild(sel);
    row.appendChild(inner);
    return row;
  }

  _buildToggle(ctrl) {
    const row = document.createElement("div");
    row.className = "cg-row cg-row-toggle";
    const label = document.createElement("label");
    label.className = "cg-label";
    label.textContent = ctrl.label;
    const inv = !!ctrl.inverted;
    const input = document.createElement("input");
    input.type = "checkbox";
    input.className = "cg-toggle";
    input.checked = inv ? !ctrl.default : !!ctrl.default;
    const op = this.patch.getOpById(ctrl.id);

    if (op && ctrl.forceInitial) {
      const inPort = op.getPort(ctrl.portIn);
      if (inPort) inPort.set(ctrl.default ? 1 : 0);
    }

    input.addEventListener("change", () => {
      if (op) {
        const port = op.getPort(ctrl.portIn);
        if (port) port.set(inv ? (input.checked ? 0 : 1) : (input.checked ? 1 : 0));
      }
    });
    if (op) {
      const outPort = op.getPort(ctrl.portOut);
      if (outPort) {
        outPort.on("change", (val) => { input.checked = inv ? Number(val) === 0 : Number(val) !== 0; });
        const cur = outPort.get();
        if (cur !== undefined && cur !== null) input.checked = inv ? Number(cur) === 0 : !!cur;
      }
    }
    row.appendChild(label);
    row.appendChild(input);
    return row;
  }

  _buildButton(ctrl) {
    const row = document.createElement("div");
    row.className = "cg-row";
    const btn = document.createElement("button");
    btn.className = "cg-button";
    btn.textContent = ctrl.label;
    const op = this.patch.getOpById(ctrl.id);
    btn.addEventListener("click", () => {
      if (!op) return;
      const port = op.getPort("Pressed Trigger");
      if (port && typeof port.trigger === "function") port.trigger();
    });
    row.appendChild(btn);
    return row;
  }

  _buildFadeButton(ctrl) {
    const row = document.createElement("div");
    row.className = "cg-row";
    const btn = document.createElement("button");
    btn.className = "cg-button";
    btn.textContent = ctrl.label;
    const allControls = CONTROL_GROUPS.flatMap((g) => g.controls);

    btn.addEventListener("click", () => {
      if (this._fadeAnimRunning) return;
      this._fadeAnimRunning = true;
      btn.disabled = true;
      const animTargets = [];
      for (const t of ctrl.targets) {
        const refCtrl = allControls.find((c) => c.id === t.ref);
        if (!refCtrl) continue;
        const axisDef = refCtrl[t.axis];
        if (!axisDef) continue;
        const op = this.patch.getOpById(axisDef.opId);
        if (!op) continue;
        const portIn = op.getPort(axisDef.portIn);
        const portOut = op.getPort(axisDef.portOut);
        if (!portIn) continue;
        const currentVal = portOut ? portOut.get() : portIn.get();
        const to = Number.isFinite(Number(currentVal)) ? Number(currentVal) : axisDef.default;
        animTargets.push({ set: (v) => portIn.set(v), from: t.from, to });
      }
      if (!animTargets.length) { this._fadeAnimRunning = false; btn.disabled = false; return; }
      animTargets.forEach((it) => it.set(it.from));
      const ease = (t) => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      const start = performance.now();
      const dur = ctrl.durationMs || 5000;
      const tick = () => {
        const elapsed = performance.now() - start;
        const t = Math.max(0, Math.min(1, elapsed / dur));
        const k = ease(t);
        animTargets.forEach((it) => it.set(it.from + (it.to - it.from) * k));
        if (t < 1) requestAnimationFrame(tick);
        else { animTargets.forEach((it) => it.set(it.to)); this._fadeAnimRunning = false; btn.disabled = false; }
      };
      requestAnimationFrame(tick);
    });
    row.appendChild(btn);
    return row;
  }

  _buildMode3(ctrl) {
    const row = document.createElement("div");
    row.className = "cg-row";
    const showHeader = Boolean(ctrl.label && String(ctrl.label).trim());
    const label = showHeader ? document.createElement("label") : null;
    if (label) { label.className = "cg-label"; label.textContent = ctrl.label; }
    const valueSpan = showHeader ? document.createElement("span") : null;
    if (valueSpan) valueSpan.className = "cg-value";

    const seg = document.createElement("div");
    seg.className = "cg-seg3 cg-seg3-pos-1";
    const pill = document.createElement("span");
    pill.className = "cg-seg3-pill";
    seg.appendChild(pill);

    const colorOp = this.patch.getOpById(ctrl.color.opId);
    const gradOp = this.patch.getOpById(ctrl.gradient.opId);
    const wcCfg = ctrl.webcam || null;
    const wcOp = wcCfg ? this.patch.getOpById(wcCfg.opId) : null;
    const modeCount = wcCfg ? 4 : 3;
    if (modeCount === 4) pill.style.width = "25%";

    const modeFromValues = (c, g, wc) => {
      if (Number(wc) !== 0) return 4;
      const cc = Number(c) !== 0 ? 1 : 0;
      const gg = Number(g) !== 0 ? 1 : 0;
      if (cc === 0 && gg === 0) return 1;
      if (cc === 1 && gg === 1) return 2;
      if (cc === 0 && gg === 1) return 3;
      return 1;
    };
    const labelFromMode = (m) => (m === 1 ? "Image" : m === 2 ? "Gradient" : m === 3 ? "Mono" : "Webcam");
    const setPortsForMode = (m) => {
      const colorIn = colorOp ? colorOp.getPort(ctrl.color.portIn) : null;
      const gradIn = gradOp ? gradOp.getPort(ctrl.gradient.portIn) : null;
      const wcIn = wcOp ? wcOp.getPort(wcCfg.portIn) : null;
      if (m === 1) { if (colorIn) colorIn.set(0); if (gradIn) gradIn.set(0); if (wcIn) wcIn.set(0); }
      else if (m === 2) { if (colorIn) colorIn.set(1); if (gradIn) gradIn.set(1); if (wcIn) wcIn.set(0); }
      else if (m === 3) { if (colorIn) colorIn.set(0); if (gradIn) gradIn.set(1); if (wcIn) wcIn.set(0); }
      else { if (colorIn) colorIn.set(0); if (gradIn) gradIn.set(0); if (wcIn) wcIn.set(1); }
    };

    const modeBtns = [];
    const modeLabels = modeCount === 4 ? ["Image", "Gradient", "Mono", "Webcam"] : ["Image", "Gradient", "Mono"];
    modeLabels.forEach((text, i) => {
      const m = i + 1;
      const b = document.createElement("button");
      b.type = "button";
      b.className = "cg-seg3-btn";
      b.textContent = text;
      b.addEventListener("click", () => { setPortsForMode(m); applyVisualMode(m); if (valueSpan) valueSpan.textContent = labelFromMode(m); });
      modeBtns.push(b);
      seg.appendChild(b);
    });

    const applyVisualMode = (m) => {
      for (let p = 1; p <= modeCount; p++) seg.classList.remove("cg-seg3-pos-" + p);
      seg.classList.add("cg-seg3-pos-" + m);
      modeBtns.forEach((b, i) => b.classList.toggle("cg-active", i + 1 === m));
    };
    const syncFromPorts = () => {
      const cOut = colorOp ? colorOp.getPort(ctrl.color.portOut) : null;
      const gOut = gradOp ? gradOp.getPort(ctrl.gradient.portOut) : null;
      const wcOut = wcOp ? wcOp.getPort(wcCfg.portOut) : null;
      const m = modeFromValues(cOut ? cOut.get() : 0, gOut ? gOut.get() : 0, wcOut ? wcOut.get() : 0);
      applyVisualMode(m);
      if (valueSpan) valueSpan.textContent = labelFromMode(m);
    };
    const cOut = colorOp ? colorOp.getPort(ctrl.color.portOut) : null;
    const gOut = gradOp ? gradOp.getPort(ctrl.gradient.portOut) : null;
    const wcOut = wcOp ? wcOp.getPort(wcCfg ? wcCfg.portOut : null) : null;
    if (cOut) cOut.on("change", () => syncFromPorts());
    if (gOut) gOut.on("change", () => syncFromPorts());
    if (wcOut) wcOut.on("change", () => syncFromPorts());
    syncFromPorts();

    if (showHeader && label && valueSpan) {
      const header = document.createElement("div");
      header.className = "cg-slider-header";
      header.appendChild(label);
      header.appendChild(valueSpan);
      row.appendChild(header);
    }
    row.appendChild(seg);
    return row;
  }

  _buildOrbitXY(ctrl) {
    const KNOB_R = 6;
    const op = this.patch.getOpById(ctrl.id);
    const xOut = op ? op.getPort(ctrl.xPort) : null;
    const yOut = op ? op.getPort(ctrl.yPort) : null;
    const xIn = op ? op.getPort(ctrl.xIn) : null;
    const yIn = op ? op.getPort(ctrl.yIn) : null;

    const wrap = document.createElement("div");
    wrap.className = "cg-row cg-orbit-wrap";
    const headerEl = document.createElement("div");
    headerEl.className = "cg-orbit-header";
    const label = document.createElement("span");
    label.className = "cg-label";
    label.textContent = ctrl.label;
    const valEl = document.createElement("span");
    valEl.className = "cg-value cg-orbit-values";
    headerEl.appendChild(label);
    headerEl.appendChild(valEl);

    const pad = document.createElement("div");
    pad.className = "cg-orbit-pad";
    const crossH = document.createElement("div");
    crossH.className = "cg-orbit-cross cg-orbit-cross-h";
    const crossV = document.createElement("div");
    crossV.className = "cg-orbit-cross cg-orbit-cross-v";
    const knob = document.createElement("div");
    knob.className = "cg-orbit-knob";
    pad.appendChild(crossH);
    pad.appendChild(crossV);
    pad.appendChild(knob);

    let curX = 0, curY = 0, dragging = false;
    const fmt = (v) => Number(v).toFixed(1);
    const getPadSide = () => { const r = pad.getBoundingClientRect(); let s = Math.floor(r.width); if (s < 8) s = Math.floor(r.height); return Math.max(48, s); };
    const positionKnob = (nx, ny) => {
      const side = getPadSide();
      knob.style.left = (nx * (side - KNOB_R * 2) + KNOB_R) + "px";
      knob.style.top = ((1 - ny) * (side - KNOB_R * 2) + KNOB_R) + "px";
    };
    const updateDisplay = () => {
      valEl.textContent = `X ${fmt(curX)}  Y ${fmt(curY)}`;
      const nx = ((curX % 720) + 720) % 720 / 720;
      const ny = Math.max(0, Math.min(1, (curY + 90) / 180));
      positionKnob(nx, ny);
    };
    const setFromPad = (clientX, clientY) => {
      const rect = pad.getBoundingClientRect();
      const nx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const ny = Math.max(0, Math.min(1, 1 - (clientY - rect.top) / rect.height));
      curX = nx * 720;
      curY = ny * 180 - 90;
      if (xIn) xIn.set(nx);
      if (yIn) yIn.set(ny);
      updateDisplay();
    };
    pad.addEventListener("mousedown", (e) => { dragging = true; setFromPad(e.clientX, e.clientY); e.preventDefault(); });
    window.addEventListener("mousemove", (e) => { if (!dragging) return; setFromPad(e.clientX, e.clientY); });
    window.addEventListener("mouseup", () => { const was = dragging; dragging = false; if (was) this._schedulePresetSaveHintUpdate(); });

    if (xOut) { xOut.on("change", (v) => { if (dragging) return; curX = Number(v) || 0; updateDisplay(); }); const cx = xOut.get(); if (cx !== undefined) curX = Number(cx) || 0; }
    if (yOut) { yOut.on("change", (v) => { if (dragging) return; curY = Number(v) || 0; updateDisplay(); }); const cy = yOut.get(); if (cy !== undefined) curY = Number(cy) || 0; }
    updateDisplay();
    if (typeof ResizeObserver !== "undefined") { new ResizeObserver(() => updateDisplay()).observe(pad); }
    requestAnimationFrame(() => updateDisplay());

    const resetBtn = document.createElement("button");
    resetBtn.type = "button";
    resetBtn.className = "cg-orbit-reset";
    resetBtn.textContent = "Reset";
    resetBtn.addEventListener("click", () => { if (op) { const rp = op.getPort("Reset"); if (rp && typeof rp.trigger === "function") rp.trigger(); } });

    wrap.appendChild(headerEl);
    wrap.appendChild(pad);
    wrap.appendChild(resetBtn);
    return wrap;
  }

  _buildXYPair(ctrl) {
    const KNOB_R = 6;
    const xOp = this.patch.getOpById(ctrl.x.opId);
    const yOp = this.patch.getOpById(ctrl.y.opId);
    const xOut = xOp ? xOp.getPort(ctrl.x.portOut) : null;
    const yOut = yOp ? yOp.getPort(ctrl.y.portOut) : null;
    const xIn = xOp ? xOp.getPort(ctrl.x.portIn) : null;
    const yIn = yOp ? yOp.getPort(ctrl.y.portIn) : null;

    let curX = ctrl.x.default, curY = ctrl.y.default, dragging = false;
    const decimalsForStep = (step) => { if (!Number.isFinite(step) || step <= 0) return 5; const s = String(step); const dot = s.indexOf("."); return dot === -1 ? 0 : Math.min(6, s.length - dot - 1); };
    const xDec = decimalsForStep(ctrl.x.step), yDec = decimalsForStep(ctrl.y.step);
    const fmtX = (v) => Number(v).toFixed(xDec), fmtY = (v) => Number(v).toFixed(yDec);

    const wrap = document.createElement("div");
    wrap.className = "cg-row cg-xy-wrap";
    const headerEl = document.createElement("div");
    headerEl.className = "cg-orbit-header";
    const label = document.createElement("span");
    label.className = "cg-label";
    label.textContent = ctrl.label;
    const valEl = document.createElement("span");
    valEl.className = "cg-value";
    headerEl.appendChild(label);
    headerEl.appendChild(valEl);

    let _xSl = null, _ySl = null, _xSlVal = null, _ySlVal = null;

    const pad = document.createElement("div");
    pad.className = "cg-orbit-pad";
    const crossH = document.createElement("div");
    crossH.className = "cg-orbit-cross cg-orbit-cross-h";
    const crossV = document.createElement("div");
    crossV.className = "cg-orbit-cross cg-orbit-cross-v";
    const knob = document.createElement("div");
    knob.className = "cg-orbit-knob";
    pad.appendChild(crossH);
    pad.appendChild(crossV);
    pad.appendChild(knob);

    const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
    const snap = (v, step) => { if (!Number.isFinite(step) || step <= 0) return v; return Math.round(v / step) * step; };
    const getPadSide = () => { const r = pad.getBoundingClientRect(); let s = Math.floor(r.width); if (s < 8) s = Math.floor(r.height); return Math.max(48, s); };

    const setKnobFromValues = () => {
      const nx = clamp((curX - ctrl.x.min) / (ctrl.x.max - ctrl.x.min), 0, 1);
      const ny = clamp((curY - ctrl.y.min) / (ctrl.y.max - ctrl.y.min), 0, 1);
      const side = getPadSide();
      knob.style.left = (nx * (side - KNOB_R * 2) + KNOB_R) + "px";
      knob.style.top = ((1 - ny) * (side - KNOB_R * 2) + KNOB_R) + "px";
    };
    const updateDisplay = () => {
      valEl.textContent = `${ctrl.xLabel} ${fmtX(curX)}  ${ctrl.yLabel} ${fmtY(curY)}`;
      setKnobFromValues();
      if (_xSl) { _xSl.value = String(curX); if (_xSlVal) _xSlVal.textContent = fmtX(curX); }
      if (_ySl) { _ySl.value = String(curY); if (_ySlVal) _ySlVal.textContent = fmtY(curY); }
    };
    const setFromPad = (clientX, clientY) => {
      const rect = pad.getBoundingClientRect();
      const nx = clamp((clientX - rect.left) / rect.width, 0, 1);
      const ny = clamp(1 - (clientY - rect.top) / rect.height, 0, 1);
      curX = clamp(snap(ctrl.x.min + nx * (ctrl.x.max - ctrl.x.min), ctrl.x.step), ctrl.x.min, ctrl.x.max);
      curY = clamp(snap(ctrl.y.min + ny * (ctrl.y.max - ctrl.y.min), ctrl.y.step), ctrl.y.min, ctrl.y.max);
      if (xIn) xIn.set(curX);
      if (yIn) yIn.set(curY);
      updateDisplay();
    };
    pad.addEventListener("mousedown", (e) => { dragging = true; setFromPad(e.clientX, e.clientY); e.preventDefault(); });
    window.addEventListener("mousemove", (e) => { if (!dragging) return; setFromPad(e.clientX, e.clientY); });
    window.addEventListener("mouseup", () => { const was = dragging; dragging = false; if (was) this._schedulePresetSaveHintUpdate(); });

    if (xOut) { xOut.on("change", (v) => { if (dragging) return; const n = Number(v); if (Number.isFinite(n)) { curX = n; updateDisplay(); } }); }
    if (yOut) { yOut.on("change", (v) => { if (dragging) return; const n = Number(v); if (Number.isFinite(n)) { curY = n; updateDisplay(); } }); }

    // Initial sync
    if (xOut) { const v = xOut.get(); if (v !== undefined && v !== null) curX = Number(v); }
    if (yOut) { const v = yOut.get(); if (v !== undefined && v !== null) curY = Number(v); }
    updateDisplay();
    if (typeof ResizeObserver !== "undefined") { new ResizeObserver(() => updateDisplay()).observe(pad); }
    requestAnimationFrame(() => updateDisplay());

    // Axis sliders
    const makeXYSlider = (axisLabel, cfg, getCur, setCur) => {
      const div = document.createElement("div");
      div.className = "cg-row";
      const hdr = document.createElement("div");
      hdr.className = "cg-slider-header";
      const lbl = document.createElement("span");
      lbl.className = "cg-label";
      lbl.style.fontSize = "10px";
      lbl.style.color = "#888";
      lbl.textContent = axisLabel;
      const vspan = document.createElement("span");
      vspan.className = "cg-value";
      vspan.style.display = "inline";
      vspan.style.fontSize = "10px";
      vspan.style.color = "#888";
      hdr.appendChild(lbl);
      hdr.appendChild(vspan);
      const sl = document.createElement("input");
      sl.type = "range";
      sl.className = "cg-slider";
      sl.min = String(cfg.min);
      sl.max = String(cfg.max);
      sl.step = String(cfg.step);
      sl.value = String(getCur());
      sl.addEventListener("input", () => {
        const v = clamp(snap(parseFloat(sl.value), cfg.step), cfg.min, cfg.max);
        setCur(v);
        updateDisplay();
        this._schedulePresetSaveHintUpdate();
      });
      div.appendChild(hdr);
      div.appendChild(sl);
      return { div, sl, vspan };
    };
    const xs = makeXYSlider(ctrl.xLabel, ctrl.x, () => curX, (v) => { curX = v; if (xIn) xIn.set(v); });
    _xSl = xs.sl; _xSlVal = xs.vspan;
    const ys = makeXYSlider(ctrl.yLabel, ctrl.y, () => curY, (v) => { curY = v; if (yIn) yIn.set(v); });
    _ySl = ys.sl; _ySlVal = ys.vspan;

    wrap.appendChild(headerEl);
    wrap.appendChild(xs.div);
    wrap.appendChild(ys.div);
    wrap.appendChild(pad);
    return wrap;
  }

  _buildRecord(ctrl) {
    const op = this.patch.getOpById(ctrl.id);
    const inPort = op ? op.getPort(ctrl.portIn) : null;
    const outPort = op ? op.getPort(ctrl.portOut) : null;
    const wrap = document.createElement("div");
    wrap.className = "cg-row cg-record-inline";
    const durationRow = document.createElement("div");
    durationRow.className = "cg-record-custom";
    const presets = ctrl.presetsSec || [5, 15, 30, 60];
    const customMax = ctrl.customMaxSec ?? 600;
    const durationSelect = document.createElement("select");
    durationSelect.className = "cg-record-duration";
    presets.forEach((sec, idx) => {
      const opt = document.createElement("option");
      opt.value = String(sec);
      opt.textContent = `${sec}s`;
      if (idx === 0) opt.selected = true;
      durationSelect.appendChild(opt);
    });
    const customOpt = document.createElement("option");
    customOpt.value = "custom";
    customOpt.textContent = "Custom";
    durationSelect.appendChild(customOpt);

    const customInput = document.createElement("input");
    customInput.type = "number";
    customInput.className = "cg-record-custom-input";
    customInput.min = "0.5";
    customInput.max = String(customMax);
    customInput.step = "0.5";
    customInput.value = "10";

    const customSuffix = document.createElement("span");
    customSuffix.className = "cg-record-custom-suffix";
    customSuffix.textContent = "s";

    const progressEl = document.createElement("span");
    progressEl.className = "cg-rec-btn-progress";
    const labelEl = document.createElement("span");
    labelEl.className = "cg-rec-btn-label";
    labelEl.textContent = "\u25CF Record";
    const customBtn = document.createElement("button");
    customBtn.type = "button";
    customBtn.className = "cg-record-custom-go";
    customBtn.appendChild(progressEl);
    customBtn.appendChild(labelEl);

    const syncCustomEnabled = () => {
      const isCustom = durationSelect.value === "custom";
      customInput.disabled = !isCustom;
      customInput.style.display = isCustom ? "" : "none";
      customSuffix.style.display = isCustom ? "" : "none";
    };
    syncCustomEnabled();
    durationSelect.addEventListener("change", syncCustomEnabled);

    this._record = { inPort, outPort, buttonEl: customBtn, progressEl, labelEl, guiDriven: false, raf: null, timeoutId: null, startedAt: 0, durationMs: null };

    customBtn.addEventListener("click", () => {
      if (this._isRecordingActive()) { this._recordStop(); return; }
      let sec = Number(durationSelect.value);
      if (durationSelect.value === "custom") sec = parseFloat(customInput.value);
      if (!Number.isFinite(sec)) return;
      const clamped = Math.min(customMax, Math.max(0.5, sec));
      this._recordStartTimed(clamped);
    });

    if (outPort) {
      outPort.on("change", (val) => {
        if (this._record.guiDriven) return;
        const on = Number(val) !== 0;
        if (on && !this._record.buttonEl.classList.contains("cg-rec-active")) {
          this._record.startedAt = performance.now();
          this._record.durationMs = null;
          this._recordShowAndLoop();
        } else if (!on) {
          this._recordClearTimers();
          this._record.startedAt = 0;
          this._record.buttonEl.classList.remove("cg-rec-active");
          this._recordSetProgressVisual(0);
          this._recordSyncButtonLabel();
        }
      });
    }
    this._recordSyncButtonLabel();

    durationRow.appendChild(durationSelect);
    durationRow.appendChild(customInput);
    durationRow.appendChild(customSuffix);
    durationRow.appendChild(customBtn);
    wrap.appendChild(durationRow);
    return wrap;
  }

  // Record helpers
  _recordClearTimers() { const r = this._record; if (!r) return; if (r.raf != null) { cancelAnimationFrame(r.raf); r.raf = null; } if (r.timeoutId != null) { clearTimeout(r.timeoutId); r.timeoutId = null; } r.durationMs = null; }
  _recordSetPort(on) { const r = this._record; if (r && r.inPort) try { r.inPort.set(on ? 1 : 0); } catch (_) {} }
  _isRecordingActive() { const r = this._record; return !!(r && r.buttonEl && r.buttonEl.classList.contains("cg-rec-active")); }
  _recordSetProgressVisual(t) { const r = this._record; if (r && r.progressEl) r.progressEl.style.transform = `scaleX(${Math.max(0, Math.min(1, Number(t) || 0))})`; }
  _recordSyncButtonLabel() { const r = this._record; if (!r || !r.labelEl) return; r.labelEl.innerHTML = this._isRecordingActive() ? '\u25A0 Stop <span class="cg-rec-hint">\u2014 click any time</span>' : "\u25CF Record"; }
  _recordStop() { const r = this._record; if (!r) return; r.guiDriven = false; this._recordClearTimers(); this._recordSetPort(false); r.startedAt = 0; r.buttonEl.classList.remove("cg-rec-active"); this._recordSetProgressVisual(0); this._recordSyncButtonLabel(); }
  _recordTick() { const r = this._record; if (!r || !r.buttonEl.classList.contains("cg-rec-active")) return; const elapsed = performance.now() - r.startedAt; const t = r.durationMs != null ? Math.min(1, elapsed / r.durationMs) : Math.min(0.92, elapsed / 120000); this._recordSetProgressVisual(t); r.raf = requestAnimationFrame(() => this._recordTick()); }
  _recordShowAndLoop() { const r = this._record; if (!r) return; r.buttonEl.classList.add("cg-rec-active"); this._recordSetProgressVisual(0); if (r.raf != null) cancelAnimationFrame(r.raf); r.raf = requestAnimationFrame(() => this._recordTick()); this._recordSyncButtonLabel(); }
  _recordStartTimed(seconds) { const r = this._record; if (!r) return; const sec = Number(seconds); if (!Number.isFinite(sec) || sec <= 0) return; this._recordClearTimers(); r.guiDriven = true; r.startedAt = performance.now(); r.durationMs = sec * 1000; this._recordShowAndLoop(); this._recordSetPort(true); r.timeoutId = setTimeout(() => { r.timeoutId = null; this._recordStop(); }, r.durationMs); }

  _buildFileInput(ctrl, opts) {
    opts = opts || {};
    const row = document.createElement("div");
    row.className = "cg-row cg-file-row";
    const inner = document.createElement("div");
    inner.className = "cg-file-inner";
    const nameEl = document.createElement("div");
    nameEl.className = "cg-file-name";
    nameEl.textContent = "\u2014";
    const fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.className = "cg-file-native";
    fileInput.accept = ctrl.accept || "image/*";
    const chooseBtn = document.createElement("button");
    chooseBtn.type = "button";
    chooseBtn.className = "cg-file-choose";
    chooseBtn.textContent = "Choose File";
    const clearBtn = document.createElement("button");
    clearBtn.type = "button";
    clearBtn.className = "cg-file-clear";
    clearBtn.title = "Clear";
    clearBtn.textContent = "\u2715";
    const statusEl = document.createElement("div");
    statusEl.className = "cg-file-status";
    statusEl.style.display = "none";

    const op = this.patch.getOpById(ctrl.id);
    const videoOp = ctrl.videoOpId ? this.patch.getOpById(ctrl.videoOpId) : null;
    let _activeMediaOp = null;

    const syncClearBtn = () => {
      const checkOp = _activeMediaOp || op;
      const numPort = checkOp ? checkOp.getPort("Num Files") : null;
      const np = checkOp ? checkOp.getPort("Filename") : null;
      const dataPort = checkOp ? checkOp.getPort("Data URL") : null;
      const n = numPort ? Number(numPort.get()) : 0;
      const name = np ? String(np.get() || "").trim() : "";
      const data = dataPort ? String(dataPort.get() || "").trim() : "";
      const hasFile = (Number.isFinite(n) && n > 0) || name.length > 0 || (data.length > 0 && data !== "data:,");
      clearBtn.disabled = !hasFile;
    };

    const pushToPatch = (dataUrl, filename, fileObj) => {
      if (!op) return;
      _activeMediaOp = op;
      const dataPort = op.getPort("Data URL");
      const namePort = op.getPort("Filename");
      const numPort = op.getPort("Num Files");
      const filePort = op.getPort("File Object");
      const urlsArr = op.getPort("Data URLs");
      const namesArr = op.getPort("Filenames");
      const changedPort = op.getPort("File Changed");
      if (dataPort) dataPort.set(dataUrl || "");
      if (namePort) namePort.set(filename || "");
      if (numPort) numPort.set(dataUrl ? 1 : 0);
      if (filePort) filePort.set(fileObj || null);
      if (urlsArr && typeof urlsArr.setRef === "function") urlsArr.setRef(dataUrl ? [dataUrl] : []);
      if (namesArr && typeof namesArr.setRef === "function") namesArr.setRef(filename ? [filename] : []);
      if (changedPort && typeof changedPort.trigger === "function") changedPort.trigger();
      syncClearBtn();
    };

    const pushVideoToPatch = (dataUrl, filename) => {
      if (!videoOp) return;
      _activeMediaOp = videoOp;
      const dataPort = videoOp.getPort("Data URL");
      const namePort = videoOp.getPort("Filename");
      const numPort = videoOp.getPort("Num Files");
      if (dataPort) dataPort.set(dataUrl || "");
      if (namePort) namePort.set(filename || "");
      if (numPort) numPort.set(dataUrl ? 1 : 0);
      syncClearBtn();
    };

    const handleFile = (file) => {
      if (!file) return;
      const isVideo = file.type.startsWith("video/");
      nameEl.textContent = file.name;
      if (isVideo && videoOp) {
        statusEl.textContent = "Loading video\u2026";
        statusEl.style.display = "";
        clearBtn.disabled = true;
        const reader = new FileReader();
        reader.onload = () => { statusEl.style.display = "none"; pushVideoToPatch(reader.result, file.name); clearBtn.disabled = false; };
        reader.onerror = () => { statusEl.textContent = "Error \u2014 try a smaller file"; statusEl.style.display = ""; };
        reader.readAsDataURL(file);
        return;
      }
      const reader = new FileReader();
      reader.onload = () => { nameEl.textContent = file.name; pushToPatch(reader.result, file.name, file); };
      reader.readAsDataURL(file);
    };

    this._fileInputHandleFile = handleFile;

    chooseBtn.addEventListener("click", () => fileInput.click());
    fileInput.addEventListener("change", () => { const f = fileInput.files && fileInput.files[0]; if (f) handleFile(f); });
    clearBtn.addEventListener("click", () => {
      fileInput.value = "";
      nameEl.textContent = "\u2014";
      statusEl.style.display = "none";
      pushToPatch("", "", null);
      if (videoOp) pushVideoToPatch("", "");
      _activeMediaOp = null;
    });

    // Drag & drop
    ["dragenter", "dragover"].forEach((ev) => { row.addEventListener(ev, (e) => { e.preventDefault(); e.stopPropagation(); row.classList.add("cg-file-drag"); }); });
    row.addEventListener("dragleave", (e) => { if (!row.contains(e.relatedTarget)) row.classList.remove("cg-file-drag"); });
    row.addEventListener("drop", (e) => {
      e.preventDefault(); e.stopPropagation(); row.classList.remove("cg-file-drag");
      const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f && f.type && (f.type.startsWith("image/") || f.type.startsWith("video/"))) handleFile(f);
    });

    if (op) {
      const namePort = op.getPort("Filename");
      if (namePort) {
        namePort.on("change", (val) => { const name = val == null ? "" : String(val); if (name) nameEl.textContent = name; syncClearBtn(); });
        const cur = namePort.get();
        if (cur) nameEl.textContent = cur;
      }
    }

    row._cgSyncClearBtn = syncClearBtn;
    syncClearBtn();

    inner.appendChild(chooseBtn);
    inner.appendChild(clearBtn);
    const labelDiv = document.createElement("div");
    labelDiv.className = "cg-label cg-file-label";
    labelDiv.textContent = (ctrl.label || "File") + ":";
    row.appendChild(labelDiv);
    row.appendChild(inner);
    row.appendChild(nameEl);
    row.appendChild(statusEl);
    row.appendChild(fileInput);
    return row;
  }

  // ── Variations ────────────────────────────────────────────────────

  _snapToStep(v, min, step) {
    const n = Number(step), mn = Number(min), val = Number(v);
    if (!Number.isFinite(val)) return mn;
    if (!Number.isFinite(n) || n <= 0) return val;
    return mn + Math.round((val - mn) / n) * n;
  }

  _generateOneVariation() {
    const controls = this._getPresetControls();
    const values = {};
    controls.forEach((ctrl) => {
      if (ctrl.type === "slider") {
        const r = ctrl.min + Math.random() * (ctrl.max - ctrl.min);
        values[ctrl.id] = Math.max(ctrl.min, Math.min(ctrl.max, this._snapToStep(r, ctrl.min, ctrl.step)));
        return;
      }
      if (ctrl.type === "xyPair") {
        const rx = ctrl.x.min + Math.random() * (ctrl.x.max - ctrl.x.min);
        const ry = ctrl.y.min + Math.random() * (ctrl.y.max - ctrl.y.min);
        values[ctrl.id + ":x"] = Math.max(ctrl.x.min, Math.min(ctrl.x.max, this._snapToStep(rx, ctrl.x.min, ctrl.x.step)));
        values[ctrl.id + ":y"] = Math.max(ctrl.y.min, Math.min(ctrl.y.max, this._snapToStep(ry, ctrl.y.min, ctrl.y.step)));
        return;
      }
      if (ctrl.type === "orbitXY") {
        values[ctrl.id + ":" + ctrl.xIn] = Math.random();
        values[ctrl.id + ":" + ctrl.yIn] = Math.random();
      }
    });
    return values;
  }

  _ensureVariations() {
    if (!this._variations) {
      this._variations = Array.from({ length: 100 }, () => this._generateOneVariation());
      this._variationIdx = -1;
    }
  }

  _stepVariation(delta) {
    if (this._isTransitioningPreset) return;
    this._ensureVariations();
    const count = this._variations.length;
    if (this._variationIdx < 0) this._variationIdx = delta > 0 ? 0 : count - 1;
    else this._variationIdx = (this._variationIdx + delta + count) % count;
    const idx = this._variationIdx;
    if (this._variationCountEl) this._variationCountEl.textContent = `${idx + 1} / ${count}`;
    this._transitionToPreset({ name: `Variation ${idx + 1}`, builtIn: false, values: this._variations[idx] }, 150);
  }

  _transitionToPreset(preset, durationMs) {
    if (!preset) return;
    this._isTransitioningPreset = true;
    const controls = this._getPresetControls();
    const startValues = this._readCurrentValues();
    const animTargets = [];

    controls.forEach((ctrl) => {
      if (ctrl.type === "slider") {
        const from = Number(startValues[ctrl.id]);
        const to = preset.values[ctrl.id];
        if (to === undefined || !Number.isFinite(from)) return;
        const op = this.patch.getOpById(ctrl.id);
        if (!op) return;
        const port = op.getPort(ctrl.portIn);
        if (!port) return;
        animTargets.push({ set: (v) => port.set(v), from, to: Number(to) });
        return;
      }
      if (ctrl.type === "orbitXY") {
        const op = this.patch.getOpById(ctrl.id);
        if (!op) return;
        const xPort = op.getPort(ctrl.xIn);
        const yPort = op.getPort(ctrl.yIn);
        if (xPort) { const from = Number(startValues[ctrl.id + ":" + ctrl.xIn]); const to = preset.values[ctrl.id + ":" + ctrl.xIn]; if (to !== undefined && Number.isFinite(from)) animTargets.push({ set: (v) => xPort.set(v), from, to: Number(to) }); }
        if (yPort) { const from = Number(startValues[ctrl.id + ":" + ctrl.yIn]); const to = preset.values[ctrl.id + ":" + ctrl.yIn]; if (to !== undefined && Number.isFinite(from)) animTargets.push({ set: (v) => yPort.set(v), from, to: Number(to) }); }
        return;
      }
      if (ctrl.type === "xyPair") {
        const xOp = this.patch.getOpById(ctrl.x.opId);
        const yOp = this.patch.getOpById(ctrl.y.opId);
        const xPort = xOp ? xOp.getPort(ctrl.x.portIn) : null;
        const yPort = yOp ? yOp.getPort(ctrl.y.portIn) : null;
        const fromX = Number(startValues[ctrl.id + ":x"]), fromY = Number(startValues[ctrl.id + ":y"]);
        const toX = preset.values[ctrl.id + ":x"], toY = preset.values[ctrl.id + ":y"];
        if (xPort && toX !== undefined && Number.isFinite(fromX)) animTargets.push({ set: (v) => xPort.set(v), from: fromX, to: Number(toX) });
        if (yPort && toY !== undefined && Number.isFinite(fromY)) animTargets.push({ set: (v) => yPort.set(v), from: fromY, to: Number(toY) });
      }
    });

    if (!animTargets.length) { this._activePresetName = preset.name; this._renderPresetButtons(); this._isTransitioningPreset = false; return; }

    const ease = (t) => t * t * (3 - 2 * t); // smoothstep
    const start = performance.now();
    const tick = () => {
      const elapsed = performance.now() - start;
      const t = Math.max(0, Math.min(1, elapsed / Math.max(1, durationMs)));
      const k = ease(t);
      animTargets.forEach((it) => it.set(it.from + (it.to - it.from) * k));
      if (t < 1) requestAnimationFrame(tick);
      else { animTargets.forEach((it) => it.set(it.to)); this._activePresetName = preset.name; this._renderPresetButtons(); this._isTransitioningPreset = false; }
    };
    requestAnimationFrame(tick);
  }
}

// ─── Public init ────────────────────────────────────────────────────

window.CablesGUI = {
  _instance: null,
  init(patch) {
    if (this._instance) return this._instance;
    const gui = new CablesGUI(patch);
    gui.build();
    this._instance = gui;
    void gui._bootstrapPresets();
    return gui;
  },
};
