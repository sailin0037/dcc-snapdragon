"use strict";

const element = id => document.getElementById(id);
const commandPrefix = "service call SurfaceFlinger 1015 i32";
const backend = "sh /data/adb/modules/dcc/displayctl.sh";
const legacyPresetKey = "dpu-studio-presets-v1";
const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const controlIds = ["contrast", "offset", "saturation", "red", "green", "blue"];
const presetButtons = document.querySelectorAll("[data-preset]");
const deviceButtons = document.querySelectorAll(
  ".dock button, #save, #command-run, #revert, #reset, #preset-save, #preset-load, #preset-apply, #preset-delete, " +
  "#import-find, #import-review, #import-confirm, #export-json, #apps-toggle, #app-find, #app-assign, #app-remove, " +
  "#catm-toggle, #catm-probe"
);
const profiles = {
  fps: [1.15, 0.03, 1.35, 1.06, 0.96, 1.02],
  night: [1, -0.03, 0, 0.85, 0, 0],
  identity: [1, 0, 1, 1, 1, 1]
};
const cinema = [1.24, -0.06, -0.01, 0, -0.06, 1.24, -0.01, 0, -0.06, -0.06, 1.29, 0, -0.05, -0.05, -0.05, 1];
const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const kelvinSlider = element("kelvin");
const kelvinField = element("kelvin-value");
const neutralKelvin = Number(kelvinSlider.defaultValue);
// Sampled sRGB blackbody colours from Mitchell Charity's 10° observer table.
const temperatureSamples = [
  [2500, 255, 161, 72],
  [3500, 255, 196, 137],
  [4500, 255, 219, 186],
  [5500, 255, 236, 224],
  [6500, 255, 249, 253],
  [7500, 235, 238, 255],
  [8500, 220, 229, 255],
  [10000, 204, 219, 255]
];
const neutralRgb = temperatureSamples.find(([kelvin]) => kelvin === neutralKelvin).slice(1);
const matrixFields = new Map();
const packageName = /^[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)+$/;
const adaptiveProfiles = new Map([
  ["catm_deep_black", "OLED Deep Black"],
  ["catm_movie", "Cinema / Movie HDR"],
  ["catm_sweet_spot", "Enemy Spot (Sweet Spot)"],
  ["catm_bit_bright", "Bit Bright (Indoor/Outdoor)"],
  ["catm_esports_bright", "Esports Bright (High Vis)"],
  ["catm_esports_only", "Extreme Esports Only"]
]);
let pending = false;
let callbackId = 0;
let trial;
let timer;
let importReview;
let appsEnabled = false;
let baseGrade;
let clipboardInUse = false;
let catmEnabled = false;
let catmLocked = false;
let catmRefresh;

function updateMotionPause() {
  const editing = document.activeElement?.matches("textarea, input:not([type=range]), select");
  const root = document.documentElement;
  const paused = pending || clipboardInUse || Boolean(editing);
  if (root.classList.contains("interaction-paused") === paused) return;
  root.classList.toggle("interaction-paused", paused);
  document.dispatchEvent(new Event("dcc:interaction"));
}

document.addEventListener("focusin", updateMotionPause);
document.addEventListener("focusout", () => queueMicrotask(updateMotionPause));

const viewport = window.visualViewport;
if (viewport) {
  viewport.addEventListener("resize", () => {
    const keyboardOpen = viewport.scale === 1 && window.innerHeight - viewport.height > 120;
    if (keyboardOpen) document.body.style.setProperty("--keyboard-viewport", viewport.height + "px");
    document.body.classList.toggle("keyboard-open", keyboardOpen);
  });
}

function status(id, message, error = false) {
  const node = element(id);
  node.textContent = message;
  node.dataset.error = String(error);
}

function formatCommand(values) {
  const args = values.length ? "1 " + values.map(value => "f " + value).join(" ") : "0";
  return "su -c '" + commandPrefix + " " + args + "'";
}

function parseCommand(input) {
  const normalized = input.trim().replace(/\\\r?\n/g, " ")
    .replace(/^(?:\/system\/bin\/)?su\s+-c\s+(["'])([\s\S]+)\1$/, "$2")
    .trim();
  const [service, call, name, code, type, enabled, ...fields] = normalized.split(/\s+/);
  const serviceName = service === "/system/bin/service" ? "service" : service;
  if ([serviceName, call, name, code, type].join(" ") !== commandPrefix) {
    throw new Error("Enter a SurfaceFlinger 1015 command.");
  }
  if (enabled === "0" && !fields.length) return [];
  if (enabled !== "1" || fields.length !== 32) {
    throw new Error("Use i32 1 with 16 float arguments, or i32 0 to disable the matrix.");
  }
  const values = [];
  for (let i = 0; i < fields.length; i += 2) {
    const value = fields[i + 1];
    if (fields[i] !== "f" || !decimal.test(value) || Math.abs(Number(value)) > 3.4028234e38) {
      throw new Error("Each matrix entry must be a finite float.");
    }
    values.push(value);
  }
  if ([3, 7, 11, 15].some((i, index) => Number(values[i]) !== Number(index === 3))) {
    throw new Error("The affine alpha row must be 0, 0, 0, 1.");
  }
  return values;
}

function stage(values, source, preset) {
  resetTemperature();
  baseGrade = { values, source, preset };
  renderGrade();
}

function renderGrade() {
  const { values, source, preset } = baseGrade;
  const kelvin = kelvinSlider.valueAsNumber;
  const tinted = kelvin !== neutralKelvin;
  const matrix = tinted ? tintMatrix(values, kelvin) : values;
  element("command").value = formatCommand(matrix);
  element("matrix-source").textContent = tinted ? source + " · " + kelvin + " K" : source;
  syncGrid(matrix);
  selectPreset(tinted ? undefined : preset);
}

function syncGrid(values) {
  for (const [index, input] of matrixFields) input.value = (values.length ? values : identity)[index];
}

function buildGrid() {
  const outputs = ["Red", "Green", "Blue"];
  for (const [row, channel] of outputs.entries()) {
    const line = element("matrix-grid").insertRow();
    const heading = document.createElement("th");
    heading.scope = "row";
    heading.textContent = channel;
    line.append(heading);
    for (const [column, source] of ["red input", "green input", "blue input", "offset"].entries()) {
      const input = document.createElement("input");
      input.type = "number";
      input.step = "any";
      input.inputMode = "decimal";
      input.setAttribute("aria-label", channel + " output from " + source);
      matrixFields.set(column * 4 + row, input);
      line.insertCell().append(input);
      input.addEventListener("input", () => {
        const values = [...identity];
        for (const [index, field] of matrixFields) {
          const value = field.valueAsNumber;
          if (!Number.isFinite(value) || Math.abs(value) > 3.4028234e38) {
            markEdited();
            status("matrix-status", "Enter a finite number in each matrix cell.", true);
            return;
          }
          values[index] = field.value;
        }
        element("command").value = formatCommand(values);
        markEdited(values);
      });
    }
  }
}

function selectPreset(name) {
  for (const button of presetButtons) {
    const pressed = String(button.dataset.preset === name);
    if (button.getAttribute("aria-pressed") !== pressed) button.setAttribute("aria-pressed", pressed);
  }
}

function markEdited(values) {
  const source = "Custom matrix";
  resetTemperature();
  baseGrade = values && { values, source };
  element("matrix-source").textContent = source;
  selectPreset();
  status("matrix-status", "");
}

function commandEdited() {
  try {
    const values = parseCommand(element("command").value);
    syncGrid(values);
    markEdited(values);
  } catch {
    markEdited();
    // Pasting or typing a partial command leaves the previous grid values visible.
  }
}

async function pasteCommand() {
  const editor = element("command");
  let pasted;
  try {
    pasted = await navigator.clipboard.readText();
  } catch {
    editor.focus();
    status("matrix-status", "Touch and hold the editor, then choose Paste.");
    return;
  }
  if (!pasted.trim()) {
    status("matrix-status", "Clipboard is empty.", true);
    return;
  }
  editor.value = pasted;
  try {
    const values = parseCommand(pasted);
    syncGrid(values);
    markEdited(values);
    status("matrix-status", "Command pasted. Tap Run command to apply it.");
  } catch (error) {
    markEdited();
    status("matrix-status", error.message, true);
  }
}

async function copyCommand() {
  const editor = element("command");
  let command;
  try {
    command = formatCommand(parseCommand(editor.value));
  } catch (error) {
    status("matrix-status", error.message, true);
    return;
  }
  try {
    await navigator.clipboard.writeText(command);
  } catch {
    editor.value = command;
    const previousFocus = document.activeElement;
    let copied = false;
    editor.readOnly = true;
    try {
      editor.focus({ preventScroll: true });
      editor.select();
      copied = document.execCommand("copy");
    } catch {
      // Leave the command selected so Android's native copy action is available.
    } finally {
      editor.readOnly = false;
    }
    if (!copied) {
      status("matrix-status", "Command selected. Touch and hold, then choose Copy.");
      return;
    }
    previousFocus?.focus({ preventScroll: true });
  }
  status("matrix-status", "Terminal command copied.");
}

function updateRange(input) {
  const min = Number(input.min);
  const max = Number(input.max);
  const percent = (input.valueAsNumber - min) / (max - min) * 100;
  input.style.setProperty("--level", percent + "%");
}

function resetTemperature() {
  kelvinSlider.value = neutralKelvin;
  kelvinField.value = neutralKelvin;
  updateRange(kelvinSlider);
  kelvinSlider.setAttribute("aria-valuetext", neutralKelvin + " kelvin");
}

function tintMatrix(values, kelvin) {
  const upper = Math.max(1, temperatureSamples.findIndex(([sample]) => sample >= kelvin));
  const [from, ...start] = temperatureSamples[upper - 1];
  const [to, ...end] = temperatureSamples[upper];
  const fraction = (kelvin - from) / (to - from);
  const gains = start.map((channel, index) =>
    (channel + (end[index] - channel) * fraction) / neutralRgb[index]);
  const peak = Math.max(...gains);

  // Scale each RGB output row, including its offset, and preserve the affine alpha row.
  return (values.length ? values : identity).map((value, index) => {
    const row = index % 4;
    return row === 3 ? value : Number((value * (gains[row] / peak)).toPrecision(9));
  });
}

function stageTemperature() {
  if (!baseGrade) {
    resetTemperature();
    status("matrix-status", "Complete the custom matrix before adjusting Kelvin.", true);
    return;
  }
  kelvinSlider.setAttribute("aria-valuetext", kelvinSlider.value + " kelvin");
  renderGrade();
}

function stageSliders(preset) {
  const values = controlIds.map(id => element(id + "-value").valueAsNumber);
  if (controlIds.some((id, index) =>
    !Number.isFinite(values[index]) || values[index] < Number(element(id).min) || values[index] > Number(element(id).max)
  )) return;
  const [contrast, floor, saturation, ...gains] = values;
  const weights = [0.2126, 0.7152, 0.0722];
  const matrix = weights.flatMap((weight, input) => [
    ...gains.map((gain, output) =>
      Number(((weight * (1 - saturation) + (input === output ? saturation : 0)) * contrast * gain).toPrecision(9))),
    0
  ]);
  matrix.push(...gains.map(gain => Number((floor * gain).toPrecision(9))), 1);
  baseGrade = { values: matrix, source: "From sliders", preset };
  renderGrade();
}

function setProfile(name) {
  if (name === "cinema") {
    stage(cinema, "OLED Deep Black", name);
  } else {
    resetTemperature();
    controlIds.forEach((id, index) => {
      element(id).value = profiles[name][index];
      element(id + "-value").value = profiles[name][index];
      updateRange(element(id));
    });
    stageSliders(name);
  }
}

function rootCommand(command) {
  if (typeof window.ksu?.exec !== "function") {
    return Promise.reject(new Error("Open this WebUI in KernelSU Next to use device controls."));
  }
  return new Promise((resolve, reject) => {
    const name = "dccCallback" + ++callbackId;
    const timer = setTimeout(() => {
      delete window[name];
      reject(new Error("Timed out waiting for the root command result."));
    }, 15000);
    window[name] = (code, stdout, stderr) => {
      clearTimeout(timer);
      delete window[name];
      if (code === 0) resolve(stdout.trim());
      else {
        const error = new Error(stderr.trim() || stdout.trim() || "Root command failed (" + code + ").");
        error.exitCode = code;
        reject(error);
      }
    };
    try {
      window.ksu.exec(backend + " " + command, name);
    } catch (error) {
      clearTimeout(timer);
      delete window[name];
      reject(error);
    }
  });
}

async function run(statusId, task) {
  if (pending) return;
  pending = true;
  updateMotionPause();
  for (const button of deviceButtons) button.setAttribute("aria-disabled", "true");
  status(statusId, "Working…");
  try {
    await new Promise(resolve => setTimeout(resolve, 0));
    status(statusId, await task());
  } catch (error) {
    status(statusId, error.message, true);
  } finally {
    pending = false;
    updateMotionPause();
    for (const button of deviceButtons) button.removeAttribute("aria-disabled");
  }
}

function sendMatrix(operation, statusId = "status") {
  return run(statusId, async () => {
    status(statusId === "status" ? "matrix-status" : "status", "");
    const matrix = stagedMatrix();
    const target = operation === "save" && !matrix.length ? "reset" : operation;
    await rootCommand([target, ...matrix].join(" "));
    showTrial("");
    showComparison();
    if (target === "reset") return "Reset requested and boot matrix cleared.";
    return target === "save" ? "Grade saved for boot." : "Grade applied for this session.";
  });
}

function stagedMatrix() {
  if ([...matrixFields.values()].some(input => !Number.isFinite(input.valueAsNumber) ||
      Math.abs(input.valueAsNumber) > 3.4028234e38)) {
    throw new Error("Complete the matrix grid or paste a valid command.");
  }
  return parseCommand(element("command").value);
}

async function loadBootMatrix() {
  const saved = await rootCommand("saved");
  if (!saved) return false;
  stage(parseCommand(formatCommand(saved.split(/\s+/))), "Saved for boot");
  return true;
}

function parsePresetJson(json) {
  const entries = JSON.parse(json);
  if (!Array.isArray(entries)) throw new Error("Expected a JSON array of named matrices.");
  const seen = new Set();
  return entries.map(entry => {
    if (typeof entry?.name !== "string" || !entry.name.trim() || seen.has(entry.name) ||
        !Array.isArray(entry.matrix) || entry.matrix.some(value => !Number.isFinite(value))) {
      throw new Error("Each preset needs a unique name and a numeric matrix.");
    }
    const { matrix } = entry;
    if (matrix.length && (matrix.length !== 16 || matrix.some(value => Math.abs(value) > 3.4028234e38) ||
      matrix[3] !== 0 || matrix[7] !== 0 || matrix[11] !== 0 || matrix[15] !== 1)) {
      throw new Error("Each enabled preset needs 16 finite floats and an affine alpha row.");
    }
    seen.add(entry.name);
    return { name: entry.name, matrix: entry.matrix };
  });
}

async function readPresetFile() {
  const result = await rootCommand("presets-read");
  const separator = result.indexOf("\n");
  const revision = result.slice(0, separator);
  if (separator < 0 || !/^(missing|[a-f0-9]{64})$/.test(revision)) {
    throw new Error("Invalid reply from preset storage.");
  }

  try {
    return { revision, entries: parsePresetJson(result.slice(separator + 1)) };
  } catch {
    throw new Error("Unable to read presets.json. Check that it contains valid named matrices.");
  }
}

async function updatePresetFile(update) {
  for (let attempt = 0; ; attempt++) {
    const { revision, entries } = await readPresetFile();
    const updated = update(entries, revision);
    if (!updated) return entries;
    const payload = shellQuote(JSON.stringify(updated));
    try {
      await rootCommand("presets-write " + revision + " " + payload);
      return updated;
    } catch (error) {
      if (error.exitCode !== 75 || attempt === 2) throw error;
    }
  }
}

function shellQuote(value) {
  return "'" + value.replace(/'/g, "'\\''") + "'";
}

async function migratePresets() {
  let raw;
  try {
    raw = localStorage.getItem(legacyPresetKey);
  } catch {
    return (await readPresetFile()).entries;
  }
  if (raw === null) return (await readPresetFile()).entries;

  let legacy;
  try {
    legacy = JSON.parse(raw).map(entry => {
      const name = entry.name.trim();
      if (!name) throw new Error();
      return { name, matrix: parseCommand(entry.command).map(Number) };
    });
  } catch {
    showPresets((await readPresetFile()).entries);
    throw new Error("The old WebUI presets could not be imported.");
  }
  const entries = await updatePresetFile(current => {
    const existing = new Set(current.map(entry => entry.name));
    const imported = legacy.filter(entry => {
      if (existing.has(entry.name)) return false;
      existing.add(entry.name);
      return true;
    });
    return imported.length ? [...current, ...imported] : null;
  });
  try {
    localStorage.removeItem(legacyPresetKey);
  } catch {
    // Reopening can retry the import without duplicating existing names.
  }
  return entries;
}

function showPresets(list, selected = "") {
  const select = element("preset-list");
  const appSelect = element("app-preset");
  const assigned = appSelect.value;
  const presets = document.createDocumentFragment();
  const assignments = document.createDocumentFragment();
  presets.append(new Option(list.length ? "Choose a preset" : "No saved presets", ""));
  assignments.append(new Option("Staged matrix", ""));
  for (const { name, matrix } of list) {
    presets.append(new Option(name, name, false, name === selected));
    if (matrix.length) assignments.append(new Option(name, name, false, name === assigned));
  }
  select.replaceChildren(presets);
  appSelect.replaceChildren(assignments);
  updatePresetButtons();
}

function updatePresetButtons() {
  const selected = Boolean(element("preset-list").value);
  for (const action of ["load", "apply", "delete"]) {
    element("preset-" + action).disabled = !selected || (catmLocked && action !== "delete");
  }
}

function savePreset() {
  return run("preset-status", async () => {
    const name = element("preset-name").value.trim();
    if (!name) throw new Error("Enter a name for this preset.");
    const matrix = stagedMatrix().map(Number);
    let replaced = false;
    const entries = await updatePresetFile(current => {
      replaced = current.some(preset => preset.name === name);
      return replaced
        ? current.map(preset => preset.name === name ? { name, matrix } : preset)
        : [...current, { name, matrix }];
    });
    showPresets(entries, name);
    return replaced ? "Preset updated." : "Preset saved.";
  });
}

function usePreset(apply) {
  return run("preset-status", async () => {
    const name = element("preset-list").value;
    const { entries } = await readPresetFile();
    const preset = entries.find(entry => entry.name === name);
    showPresets(entries, name);
    if (!preset) throw new Error("This preset is no longer in the file.");
    stage(preset.matrix, preset.name);
    element("preset-name").value = preset.name;
    if (!apply) return "Preset loaded. Preview it or save it to boot.";
    await rootCommand(["apply", ...preset.matrix].join(" "));
    showTrial("");
    showComparison();
    return "Preset sent to SurfaceFlinger.";
  });
}

function deletePreset() {
  return run("preset-status", async () => {
    const name = element("preset-list").value;
    const entries = await updatePresetFile(current => current.filter(preset => preset.name !== name));
    showPresets(entries);
    return "Preset deleted.";
  });
}

function showComparison(view) {
  for (const mode of ["before", "after"]) {
    element("compare-" + mode).setAttribute("aria-pressed", String(view === mode));
  }
}

function showTrial(reply) {
  clearTimeout(timer);
  const [token, seconds] = reply.split(" ");
  trial = /^[A-Za-z0-9]+$/.test(token) && Number(seconds) > 0
    ? { token, end: performance.now() + Number(seconds) * 1000 }
    : undefined;
  element("trial-controls").hidden = !trial;
  if (!trial) {
    element("trial-keep").textContent = "Keep for session";
    return;
  }
  function countdown() {
    const left = Math.ceil((trial.end - performance.now()) / 1000);
    if (left > 0) {
      element("trial-keep").textContent = "Keep · " + left + "s";
      timer = setTimeout(countdown, 250);
      return;
    }
    if (pending) {
      timer = setTimeout(countdown, 250);
      return;
    }
    checkTrial(true);
  }
  countdown();
}

function checkTrial(ended = false) {
  return run("status", async () => {
    const current = await rootCommand("trial-status");
    showTrial(current);
    return current ? "Temporary grade is active." : ended ? "Preview ended." : "";
  });
}

function startTrial() {
  return run("status", async () => {
    const matrix = stagedMatrix();
    const reply = await rootCommand(["trial-start", ...matrix].join(" "));
    showComparison();
    showTrial(reply);
    return "Preview active. It reverts automatically.";
  });
}

function compareGrade(view) {
  return run("status", async () => {
    const matrix = view === "before" ? [] : stagedMatrix();
    await rootCommand(["apply", ...matrix].join(" "));
    showTrial("");
    showComparison(view);
    return view === "before" ? "Default colour applied." : "Staged grade applied.";
  });
}

function endTrial(keep) {
  return run("status", async () => {
    if (!trial) return "The preview has ended.";
    try {
      await rootCommand((keep ? "trial-keep " : "trial-cancel ") + trial.token);
    } catch (error) {
      if (error.exitCode !== 76) throw error;
      showTrial(await rootCommand("trial-status"));
      return "That preview has ended.";
    }
    showTrial("");
    return keep ? "Grade kept for this session." : "Previous grade restored.";
  });
}

function clearImportReview() {
  if (!importReview) return;
  importReview = undefined;
  element("import-review-panel").hidden = true;
}

function reviewImport() {
  return run("transfer-status", async () => {
    clearImportReview();
    const source = element("preset-json").value;
    const imported = parsePresetJson(source);
    if (!imported.length) throw new Error("This file contains no presets.");
    const { revision, entries } = await readPresetFile();
    if (source !== element("preset-json").value) return "JSON edited. Review again.";
    const existing = new Set(entries.map(entry => entry.name));
    const changes = document.createDocumentFragment();
    for (const entry of imported) {
      const item = document.createElement("li");
      item.textContent = (existing.has(entry.name) ? "Replace · " : "Add · ") + entry.name;
      changes.append(item);
    }
    element("import-changes").replaceChildren(changes);
    importReview = { revision, imported };
    element("import-review-panel").hidden = false;
    return "Review the changes, then confirm.";
  });
}

function confirmImport() {
  return run("transfer-status", async () => {
    if (!importReview) return "Review the JSON first.";
    const { revision, imported } = importReview;
    const entries = await updatePresetFile((current, currentRevision) => {
      if (currentRevision !== revision) {
        clearImportReview();
        throw new Error("Saved presets changed. Review the import again.");
      }
      const merged = new Map(current.map(entry => [entry.name, entry]));
      for (const entry of imported) merged.set(entry.name, entry);
      return [...merged.values()];
    });
    showPresets(entries);
    clearImportReview();
    return "Imported " + imported.length + (imported.length === 1 ? " preset." : " presets.");
  });
}

function exportPresets() {
  return run("transfer-status", async () => {
    const file = await rootCommand("presets-export");
    return "Saved to Downloads/" + file;
  });
}

function findDownloads() {
  return run("transfer-status", async () => {
    const reply = await rootCommand("downloads-list");
    const files = reply ? reply.split("\n") : [];
    const select = element("preset-file");
    select.replaceChildren(new Option("Choose a JSON file", ""), ...files.map(name => new Option(name, name)));
    return files.length ? "Choose a file to review." : "Downloads contains no JSON files.";
  });
}

const testPatterns = {
  black: [0, 1, 2, 3, 4, 6, 8, 12, 16, 20, 24, 32],
  grey: [0, 23, 46, 70, 93, 116, 139, 162, 185, 209, 232, 255],
  white: [219, 227, 235, 239, 243, 247, 249, 251, 252, 253, 254, 255]
};

function showPattern() {
  const values = testPatterns[element("test-pattern").value];
  element("test-swatches").replaceChildren(...values.map(value => {
    const tile = document.createElement("div");
    tile.setAttribute("role", "listitem");
    const block = document.createElement("span");
    block.style.backgroundColor = "rgb(" + [value, value, value].join(", ") + ")";
    const label = document.createElement("span");
    label.textContent = value;
    tile.append(block, label);
    return tile;
  }));
}

async function readAppProfiles(selected = "") {
  const [mode, ...packages] = (await rootCommand("profile-list")).split(/\s+/);
  if (!["on", "off"].includes(mode) || packages.some(name => !packageName.test(name))) {
    throw new Error("Invalid reply from app profile storage.");
  }
  appsEnabled = mode === "on";
  const toggle = element("apps-toggle");
  toggle.setAttribute("aria-pressed", String(appsEnabled));
  toggle.textContent = appsEnabled ? "Disable app profiles" : "Enable app profiles";
  const select = element("app-list");
  select.replaceChildren(new Option(packages.length ? "Choose an assigned app" : "No assigned apps", ""));
  for (const name of packages.sort()) select.add(new Option(name, name));
  select.value = packages.includes(selected) ? selected : "";
  element("app-remove").disabled = !select.value;
}

function assignProfile() {
  return run("app-status", async () => {
    const app = element("app-package").value.trim();
    if (!packageName.test(app)) throw new Error("Enter an Android package name.");
    if (element("app-mode").value === "catm") {
      await rootCommand("profile-set-catm " + app + " " + element("app-catm").value);
      await readAppProfiles(app);
      return catmEnabled ? "Adaptive app profile saved." : "Adaptive app profile saved. Enable CATM to use it.";
    }
    const name = element("app-preset").value;
    let matrix;
    if (name) {
      const { entries } = await readPresetFile();
      matrix = entries.find(entry => entry.name === name)?.matrix;
    } else {
      matrix = stagedMatrix();
    }
    if (!matrix?.length) throw new Error("Choose an enabled matrix to assign.");
    await rootCommand(["profile-set", app, ...matrix].join(" "));
    await readAppProfiles(app);
    return "App switching enabled for " + app + ".";
  });
}

function setManualLock(locked) {
  if (catmLocked === locked) return;
  catmLocked = locked;
  for (const control of document.querySelectorAll(
    ".grade input, .grade button, .matrix input, .matrix textarea, .matrix button, .dock button, #save"
  )) control.disabled = locked;
  updatePresetButtons();
  if (locked) showTrial("");
}

async function readCatm() {
  const [line, error] = (await rootCommand("catm-status")).split("\n");
  const [mode, global, phase, scope, profile, source, adaptx] = line.split(" ");
  if (!["on", "off"].includes(mode) || !["on", "off"].includes(adaptx) ||
      !["idle", "starting", "active", "error"].includes(phase) ||
      (global !== "-" && !adaptiveProfiles.has(global)) ||
      ((phase === "active" || phase === "starting") &&
        (!["app", "global"].includes(scope) || !adaptiveProfiles.has(profile)))) {
    throw new Error("Invalid adaptive state.");
  }
  catmEnabled = mode === "on";
  const toggle = element("catm-toggle");
  const label = catmEnabled ? "Disable CATM" : "Enable CATM";
  if (toggle.textContent !== label) toggle.textContent = label;
  toggle.setAttribute("aria-pressed", String(catmEnabled));
  const adaptxToggle = element("adaptx-toggle");
  adaptxToggle.textContent = adaptx === "on" ? "Disable AdaptX" : "Enable AdaptX";
  adaptxToggle.setAttribute("aria-pressed", String(adaptx === "on"));
  element("catm-global").value = global;

  const locked = phase === "starting" || phase === "active";
  setManualLock(locked);
  const lock = element("catm-lock");
  lock.hidden = !locked;
  const message = locked
    ? (phase === "starting" ? "Starting CATM" : "Manual controls locked") + " · " + adaptiveProfiles.get(profile)
    : "";
  if (lock.textContent !== message) lock.textContent = message;
  const sourceLabel = source === "region" ? "SurfaceFlinger region brightness" : "Hardware histogram";
  const feedback = phase === "error" ? (error || "Adaptive sampling stopped.")
    : phase === "active" && ["region", "histogram"].includes(source) ? "Source · " + sourceLabel
    : locked ? message : catmEnabled ? "CATM is waiting for an eligible app." : "";
  if (element("catm-state").textContent !== feedback) status("catm-state", feedback, phase === "error");
}

function pollCatm() {
  if (pending || catmRefresh || document.hidden || !(catmEnabled || catmLocked || element("catm-settings").open)) return;
  catmRefresh = readCatm().catch(error => status("catm-status", error.message, true))
    .finally(() => { catmRefresh = undefined; });
}

function configureCatm(enabled) {
  const profile = element("catm-global").value;
  const adaptx = element("adaptx-toggle").getAttribute("aria-pressed") === "true" ? "on" : "off";
  return run("catm-status", async () => {
    if (catmRefresh) await catmRefresh;
    try {
      await rootCommand("catm-config " + (enabled ? "on" : "off") + " " + profile + " " + adaptx);
    } catch (error) {
      await readCatm().catch(() => {});
      throw error;
    }
    await readCatm();
    return enabled ? "Adaptive settings saved." : "CATM is off.";
  });
}

for (const id of [...controlIds, "kelvin"]) {
  const range = element(id);
  const field = element(id + "-value");
  const restage = id === "kelvin" ? stageTemperature : stageSliders;
  field.min = range.min;
  field.max = range.max;
  range.addEventListener("input", () => {
    field.value = range.value;
    updateRange(range);
    restage();
  });
  field.addEventListener("input", () => {
    const value = field.valueAsNumber;
    if (!field.checkValidity() || !Number.isFinite(value)) return;
    range.value = value;
    updateRange(range);
    restage();
  });
  field.addEventListener("change", () => {
    if (!field.checkValidity() || !Number.isFinite(field.valueAsNumber)) field.value = range.value;
    restage();
  });
}
for (const button of presetButtons) {
  button.addEventListener("click", () => setProfile(button.dataset.preset));
}
element("command").addEventListener("input", commandEdited);
for (const [id, clipboardAction] of [["command-paste", pasteCommand], ["command-copy", copyCommand]]) {
  element(id).addEventListener("click", async () => {
    if (clipboardInUse) return;
    clipboardInUse = true;
    updateMotionPause();
    try {
      await clipboardAction();
    } finally {
      clipboardInUse = false;
      updateMotionPause();
    }
  });
}
element("command-run").addEventListener("click", () => sendMatrix("apply", "matrix-status"));
element("preview").addEventListener("click", startTrial);
element("compare-before").addEventListener("click", () => compareGrade("before"));
element("compare-after").addEventListener("click", () => compareGrade("after"));
element("trial-keep").addEventListener("click", () => endTrial(true));
element("trial-cancel").addEventListener("click", () => endTrial(false));
element("apply").addEventListener("click", () => sendMatrix("apply"));
element("save").addEventListener("click", () => sendMatrix("save", "boot-status"));
element("revert").addEventListener("click", () => run("matrix-status", async () => {
  status("status", "");
  await rootCommand("restore");
  showTrial("");
  showComparison();
  const hasSaved = await loadBootMatrix();
  if (!hasSaved) setProfile("identity");
  return hasSaved ? "Boot matrix sent." : "Default colour matrix requested.";
}));
element("reset").addEventListener("click", () => run("matrix-status", async () => {
  status("status", "");
  await rootCommand("reset");
  showTrial("");
  showComparison();
  setProfile("identity");
  return "Reset requested and boot matrix cleared.";
}));
element("preset-save").addEventListener("click", savePreset);
element("preset-load").addEventListener("click", () => usePreset(false));
element("preset-apply").addEventListener("click", () => usePreset(true));
element("preset-delete").addEventListener("click", deletePreset);
element("preset-list").addEventListener("change", updatePresetButtons);
element("preset-json").addEventListener("input", clearImportReview);
element("import-find").addEventListener("click", findDownloads);
element("preset-file").addEventListener("change", event => {
  const file = event.target.value;
  if (!file) return;
  run("transfer-status", async () => {
    clearImportReview();
    element("preset-json").value = await rootCommand("downloads-read " + shellQuote(file));
    return "File loaded. Tap Review import.";
  });
});
element("import-review").addEventListener("click", reviewImport);
element("import-confirm").addEventListener("click", confirmImport);
element("export-json").addEventListener("click", exportPresets);
element("test-pattern").addEventListener("change", showPattern);
element("app-list").addEventListener("change", event => {
  element("app-remove").disabled = !event.target.value;
  if (event.target.value) element("app-package").value = event.target.value;
});
element("app-find").addEventListener("click", () => run("app-status", async () => {
  const reply = await rootCommand("app-packages");
  const names = reply.split(/\s+/).filter(name => packageName.test(name));
  const select = element("installed-apps");
  select.replaceChildren(new Option("Choose an installed app", ""), ...names.map(name => new Option(name, name)));
  select.hidden = !names.length;
  return names.length ? "Installed packages loaded." : "Enter the app’s package name.";
}));
element("installed-apps").addEventListener("change", event => {
  if (event.target.value) element("app-package").value = event.target.value;
});
element("app-assign").addEventListener("click", assignProfile);
element("app-mode").addEventListener("change", () => {
  const adaptive = element("app-mode").value === "catm";
  element("app-manual-settings").hidden = adaptive;
  element("app-catm-settings").hidden = !adaptive;
});
element("catm-toggle").addEventListener("click", () => configureCatm(!catmEnabled));
element("catm-global").addEventListener("change", () => configureCatm(catmEnabled));
element("adaptx-toggle").addEventListener("click", () => {
  const enabled = element("adaptx-toggle").getAttribute("aria-pressed") !== "true";
  element("adaptx-toggle").setAttribute("aria-pressed", String(enabled));
  configureCatm(catmEnabled);
});
element("catm-probe").addEventListener("click", () => run("catm-status", () => rootCommand("catm-probe")));
element("catm-settings").addEventListener("toggle", pollCatm);
element("app-remove").addEventListener("click", () => run("app-status", async () => {
  const app = element("app-list").value;
  if (!packageName.test(app)) throw new Error("Choose an assigned app.");
  await rootCommand("profile-remove " + app);
  await readAppProfiles();
  return "App profile removed.";
}));
element("apps-toggle").addEventListener("click", () => run("app-status", async () => {
  await rootCommand(appsEnabled ? "profile-off" : "profile-on");
  await readAppProfiles();
  if (!appsEnabled) showTrial(await rootCommand("trial-status"));
  return appsEnabled ? "App profiles enabled." : "App profiles disabled.";
}));
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && trial && !pending) checkTrial(true);
  pollCatm();
});

async function initialize() {
  buildGrid();
  for (const select of document.querySelectorAll("[data-catm-profiles]")) {
    for (const [id, name] of adaptiveProfiles) select.add(new Option(name, id));
  }
  setProfile("identity");
  showPresets([]);
  showPattern();
  if (typeof window.ksu?.exec !== "function") {
    status("status", "Open in KernelSU Next for device controls.");
    return;
  }
  await run("catm-status", async () => {
    await readCatm();
    return "";
  });
  setInterval(pollCatm, 1500);
  await run("status", async () => {
    const saved = await loadBootMatrix();
    const active = await rootCommand("trial-status");
    showTrial(active);
    if (active) return "Temporary grade is active.";
    return saved ? "Boot matrix loaded." : "Adjust a control, then preview.";
  });
  await run("preset-status", async () => {
    showPresets(await migratePresets());
    return "";
  });
  element("preset-save").disabled = false;
  await run("app-status", async () => {
    await readAppProfiles();
    return "";
  });
}

initialize();
