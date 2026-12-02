"use strict";

/* ==========================================================================
   Clips Studio — frontend sin dependencias
   ========================================================================== */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const MIN_CLIP = 0.5;
const SETTINGS_KEY = "clips.settings.v1";

const state = {
  videos: [],
  outputs: [],
  presets: {},
  current: null,          // objeto de /api/videos
  duration: 0,
  start: 0,
  end: 0,
  ranges: {},             // rango recordado por video
  transcript: null,
  words: [],              // palabras con tiempos absolutos
  highlights: {},         // resultados por video
  selectedHighlight: null,
  jobs: [],
  jobStatus: {},          // id -> status anterior (para detectar transiciones)
  newOutputs: new Set(),
  stopAtEnd: false,
  previewDirty: true,
  subtitleCache: null,
  wave: null,             // Uint8Array de picos de audio
  waveRate: 25,
  zoomWin: null,          // ventana visible de la línea ampliada {w0, w1}
  zoomDirty: true,
  corrections: {},
  reloadedTranscriptFor: new Set(),
  track: null,
  trackKey: "",
};

/* ---------------- Utilidades ---------------- */

function fmt(sec, withTenths = true) {
  if (!Number.isFinite(sec)) sec = 0;
  sec = Math.max(0, sec);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const ss = withTenths ? s.toFixed(1).padStart(4, "0") : String(Math.floor(s)).padStart(2, "0");
  const mm = String(m).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** Igual que parse_time() del CLI: 'MM:SS', 'HH:MM:SS' o segundos. */
function parseTime(value) {
  const v = String(value).trim().replace(",", ".");
  if (!v) return null;
  const parts = v.split(":").map(Number);
  if (parts.some((p) => !Number.isFinite(p))) return null;
  if (parts.length === 1) return parts[0];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

function fmtSize(bytes) {
  if (bytes > 1e9) return (bytes / 1e9).toFixed(1) + " GB";
  if (bytes > 1e6) return (bytes / 1e6).toFixed(1) + " MB";
  return Math.round(bytes / 1e3) + " KB";
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

async function api(path, opts = {}) {
  const res = await fetch(path, {
    headers: opts.body && !(opts.body instanceof FormData) ? { "Content-Type": "application/json" } : undefined,
    ...opts,
  });
  if (!res.ok) {
    let msg = res.statusText;
    try { msg = (await res.json()).detail || msg; } catch (_) { /* sin cuerpo JSON */ }
    throw new Error(typeof msg === "string" ? msg : JSON.stringify(msg));
  }
  return res.json();
}

function toast(message, { type = "info", action, onAction, timeout = 4500 } = {}) {
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.innerHTML = `<span>${escapeHtml(message)}</span>`;
  if (action) {
    const b = document.createElement("button");
    b.className = "btn sm";
    b.textContent = action;
    b.onclick = () => { onAction?.(); el.remove(); };
    el.appendChild(b);
  }
  $("#toasts").appendChild(el);
  setTimeout(() => el.remove(), timeout);
}

/* ---------------- Ajustes persistentes ---------------- */

const form = $("#clip-form");

function getSettings() {
  const fd = new FormData(form);
  return {
    mode: fd.get("mode"),
    style: fd.get("style") || "hormozi",
    hook: (fd.get("hook") || "").trim(),
    hook_duration: fd.get("hook_duration") ? Number(fd.get("hook_duration")) : null,
    watermark: (fd.get("watermark") || "").trim(),
    progress_bar: form.elements.progress_bar.checked,
    model: fd.get("model"),
    language: fd.get("language"),
    engine: fd.get("engine") || "auto",
    output_name: (fd.get("output_name") || "").trim(),
    aspect: fd.get("aspect") || "9:16",
    layout: layoutPayload(fd),
  };
}

/* ---------------- Formato y distribuciones ---------------- */

const ASPECTS = { "9:16": [1080, 1920], "4:5": [1080, 1350], "1:1": [1080, 1080] };
const LAYOUT_MODES = new Set(["manual_crop", "fit_color", "stack", "pip"]);
const REGIONS_KEY = "clips.regions.v1";
const REGION_LABELS = {
  manual_crop: { a: "Encuadre" },
  fit_color: { a: "Zona visible" },
  stack: { a: "Arriba", b: "Abajo" },
  pip: { a: "Cámara", b: "Fondo" },
};
const LAYOUT_HELP = {
  manual_crop: "Arrastra el recuadro <b>sobre el video</b> para elegir qué se ve; tira de las esquinas para hacer zoom.",
  fit_color: "Se ve el video entero sobre un color. Ajusta la <b>zona visible</b> para recortar bordes o barras negras.",
  stack: "Marca sobre el video la zona de <b>arriba</b> (p. ej. la cámara) y la de <b>abajo</b> (p. ej. la pantalla compartida o el juego).",
  pip: "Marca la <b>cámara</b> sobre el video; el <b>fondo</b> ocupa todo el clip. Ideal para gameplay, tutoriales y presentaciones.",
};

let regions = {};
try { regions = JSON.parse(localStorage.getItem(REGIONS_KEY) || "{}") || {}; } catch (_) { regions = {}; }
const saveRegions = () => { try { localStorage.setItem(REGIONS_KEY, JSON.stringify(regions)); } catch (_) { /* sin almacenamiento */ } };

const currentMode = () => form.elements.mode.value;
const currentAspect = () => ASPECTS[form.elements.aspect.value] || ASPECTS["9:16"];
const srcAspect = () => (player.videoWidth && player.videoHeight ? player.videoWidth / player.videoHeight : 16 / 9);

/** Relación ancho/alto (en píxeles) que debe respetar la zona A, o null si es libre. */
function lockedAspect(mode) {
  const [tw, th] = currentAspect();
  if (mode === "manual_crop") return tw / th;
  if (mode === "pip" && form.elements.pip_shape.value === "circle") return 1;
  return null;
}

/** Ajusta un rectángulo normalizado a una relación de aspecto (en píxeles) sin salirse del cuadro. */
function fitRect(r, aspectPx, grow = false) {
  const sa = srcAspect();
  const target = aspectPx / sa; // relación w/h en coordenadas normalizadas
  let w = r.w, h = r.h;
  if (grow ? w / h < target : w / h > target) w = h * target; else h = w / target;
  if (w > 1) { w = 1; h = w / target; }
  if (h > 1) { h = 1; w = h * target; }
  const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
  return { x: clamp(cx - w / 2, 0, 1 - w), y: clamp(cy - h / 2, 0, 1 - h), w, h };
}

function defaultRegions(mode) {
  const full = { x: 0, y: 0, w: 1, h: 1 };
  const sa = srcAspect();
  if (mode === "manual_crop") return { a: fitRect(full, lockedAspect(mode)) };
  if (mode === "fit_color") return { a: full };
  if (mode === "stack") return { a: { x: 0, y: 0, w: 0.5, h: 1 }, b: { x: 0.5, y: 0, w: 0.5, h: 1 } };
  if (mode === "pip") {
    const w = 0.24;
    return { a: { x: 0.72, y: 0.06, w, h: Math.min(0.9, w * sa) }, b: full };
  }
  return {};
}

function getRegions(mode = currentMode()) {
  if (!regions[mode]) regions[mode] = defaultRegions(mode);
  const lock = lockedAspect(mode);
  if (lock && regions[mode].a) {
    const r = regions[mode].a;
    const sa = srcAspect();
    if (Math.abs((r.w * sa) / r.h - lock) > 0.01) regions[mode].a = fitRect(r, lock);
  }
  return regions[mode];
}

function layoutPayload(fd) {
  const mode = fd.get("mode");
  const r = LAYOUT_MODES.has(mode) ? getRegions(mode) : {};
  return {
    region_a: r.a || null,
    region_b: r.b || null,
    fit_a: fd.get("fit_a") || "cover",
    fit_b: (mode === "pip" ? fd.get("pip_fit_b") : fd.get("fit_b")) || "fit",
    split: Number(fd.get("split") || 40) / 100,
    pip_size: Number(fd.get("pip_size") || 36) / 100,
    pip_corner: fd.get("pip_corner") || "tr",
    pip_shape: fd.get("pip_shape") || "circle",
    bg_color: fd.get("bg_color") || "#101010",
  };
}

function renderLayoutPanel() {
  const mode = currentMode();
  const panel = $("#layout-panel");
  panel.hidden = !LAYOUT_MODES.has(mode);
  if (panel.hidden) return;
  $("#layout-help").innerHTML = LAYOUT_HELP[mode];
  for (const el of $$("[data-for]", panel)) el.hidden = !el.dataset.for.split(" ").includes(mode);
  $("#split-out").textContent = `${form.elements.split.value}%`;
  $("#pip-size-out").textContent = `${form.elements.pip_size.value}%`;
}

/* ---- Zonas arrastrables sobre el reproductor ---- */

const regionLayer = $("#region-layer");

/** Coloca la capa exactamente sobre el área visible del video (object-fit: contain deja bandas). */
function positionRegionLayer() {
  const wrap = $(".player-wrap");
  const W = wrap.clientWidth, H = wrap.clientHeight, va = srcAspect();
  let w = W, h = W / va;
  if (h > H) { h = H; w = H * va; }
  Object.assign(regionLayer.style, { left: `${(W - w) / 2}px`, top: `${(H - h) / 2}px`, width: `${w}px`, height: `${h}px` });
}

function renderRegions() {
  const mode = currentMode();
  const show = Boolean(state.current) && LAYOUT_MODES.has(mode) && player.videoWidth > 0;
  regionLayer.hidden = !show;
  if (!show) return;
  positionRegionLayer();
  const regs = getRegions(mode);
  const labels = REGION_LABELS[mode];
  regionLayer.replaceChildren(...["b", "a"].filter((k) => regs[k] && labels[k]).map((k) => {
    const el = document.createElement("div");
    el.className = `region ${k}${Object.keys(labels).length === 1 ? " dim" : ""}`;
    el.dataset.key = k;
    const r = regs[k];
    Object.assign(el.style, { left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` });
    el.innerHTML = `<span class="region-tag">${labels[k]}</span><i data-c="nw"></i><i data-c="ne"></i><i data-c="sw"></i><i data-c="se"></i>`;
    return el;
  }));
}

let regionDrag = null;
regionLayer.addEventListener("pointerdown", (e) => {
  const el = e.target.closest(".region");
  if (!el) return;
  e.preventDefault();
  e.stopPropagation();
  const key = el.dataset.key;
  regionDrag = { key, corner: e.target.dataset.c || null, x0: e.clientX, y0: e.clientY, start: { ...getRegions()[key] } };
  el.setPointerCapture(e.pointerId);
});
regionLayer.addEventListener("pointermove", (e) => {
  if (!regionDrag) return;
  const L = regionLayer.getBoundingClientRect();
  const dx = (e.clientX - regionDrag.x0) / L.width, dy = (e.clientY - regionDrag.y0) / L.height;
  const s = regionDrag.start, MIN = 0.05;
  let r;
  if (!regionDrag.corner) {
    r = { ...s, x: clamp(s.x + dx, 0, 1 - s.w), y: clamp(s.y + dy, 0, 1 - s.h) };
  } else {
    const c = regionDrag.corner;
    // La esquina opuesta queda fija
    const ax = c.includes("w") ? s.x + s.w : s.x, ay = c.includes("n") ? s.y + s.h : s.y;
    const px = clamp((c.includes("w") ? s.x : s.x + s.w) + dx, 0, 1);
    const py = clamp((c.includes("n") ? s.y : s.y + s.h) + dy, 0, 1);
    let w = Math.max(MIN, Math.abs(px - ax)), h = Math.max(MIN, Math.abs(py - ay));
    const lock = regionDrag.key === "a" ? lockedAspect(currentMode()) : null;
    if (lock) {
      const t = lock / srcAspect();
      h = w / t;
      const maxH = c.includes("n") ? ay : 1 - ay, maxW = c.includes("w") ? ax : 1 - ax;
      if (h > maxH) { h = maxH; w = h * t; }
      if (w > maxW) { w = maxW; h = w / t; }
    }
    r = { x: c.includes("w") ? ax - w : ax, y: c.includes("n") ? ay - h : ay, w, h };
    r.w = Math.min(r.w, 1 - r.x); r.h = Math.min(r.h, 1 - r.y);
  }
  getRegions()[regionDrag.key] = r;
  const el = $(`.region[data-key="${regionDrag.key}"]`, regionLayer);
  Object.assign(el.style, { left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` });
  state.previewDirty = true;
});
const endRegionDrag = () => { if (regionDrag) { regionDrag = null; saveRegions(); } };
regionLayer.addEventListener("pointerup", endRegionDrag);
regionLayer.addEventListener("pointercancel", endRegionDrag);
new ResizeObserver(() => { if (!regionLayer.hidden) positionRegionLayer(); }).observe($(".player-wrap"));

function onLayoutChange() {
  renderLayoutPanel();
  renderRegions();
  applyAspect();
  state.previewDirty = true;
}

let faceCycle = { key: "", idx: -1 };

/** Busca caras en el fotograma actual y las usa como zonas. Cada clic repetido prueba la siguiente cara. */
async function detectCamera(twoPeople = false) {
  if (!state.current) return;
  const btn = twoPeople ? $("#btn-two-people") : $("#btn-detect-cam");
  btn.disabled = true;
  try {
    const faces = await api(`/api/faces?video=${encodeURIComponent(state.current.name)}&t=${player.currentTime.toFixed(2)}`);
    const mode = currentMode();
    const regs = getRegions(mode);
    const [tw, th] = currentAspect();
    const split = Number(form.elements.split.value) / 100;
    if (!faces.length || (twoPeople && faces.length < 2)) {
      toast(twoPeople ? "No encontré dos caras en este momento. Prueba en otro punto del video." : "No encontré caras en este momento. Prueba en otro punto o marca la zona a mano.");
      return;
    }
    if (twoPeople) {
      const [l, r] = faces.slice(0, 2).sort((p, q) => p.x - q.x);
      regs.a = fitRect(l, tw / (th * split), true);
      regs.b = fitRect(r, tw / (th * (1 - split)), true);
      form.elements.fit_a.value = "cover";
      form.elements.fit_b.value = "cover";
    } else {
      const key = `${state.current.name}|${Math.round(player.currentTime)}|${mode}`;
      faceCycle = key === faceCycle.key ? { key, idx: (faceCycle.idx + 1) % faces.length } : { key, idx: 0 };
      const face = faces[faceCycle.idx];
      if (mode === "stack") regs.a = fitRect(face, tw / (th * split), true);
      else regs.a = lockedAspect(mode) ? fitRect(face, lockedAspect(mode), true) : face;
    }
    saveRegions();
    saveSettings();
    onLayoutChange();
    toast(twoPeople ? "Dos personas detectadas"
      : faces.length > 1 ? `Cara ${faceCycle.idx + 1} de ${faces.length}. ¿No es la cámara? Pulsa otra vez para probar la siguiente.`
      : "Cámara detectada", { type: "success", timeout: 5000 });
  } catch (err) {
    toast(`No se pudo detectar: ${err.message}`, { type: "error" });
  } finally {
    btn.disabled = false;
  }
}
$("#btn-detect-cam").addEventListener("click", () => detectCamera(false));
$("#btn-two-people").addEventListener("click", () => detectCamera(true));
$("#btn-swap").addEventListener("click", () => {
  const regs = getRegions("stack");
  [regs.a, regs.b] = [regs.b, regs.a];
  const fa = form.elements.fit_a.value;
  form.elements.fit_a.value = form.elements.fit_b.value;
  form.elements.fit_b.value = fa;
  saveRegions();
  saveSettings();
  onLayoutChange();
});
$("#btn-reset-regions").addEventListener("click", () => {
  regions[currentMode()] = defaultRegions(currentMode());
  saveRegions();
  onLayoutChange();
});

function saveSettings() {
  const { output_name, hook, ...keep } = getSettings();
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(keep)); } catch (_) { /* almacenamiento no disponible */ }
}

function restoreSettings() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "null"); } catch (_) { saved = null; }
  if (!saved) return;
  for (const [k, v] of Object.entries(saved)) {
    const el = form.elements[k];
    if (!el) continue;
    if (el instanceof RadioNodeList) {
      const opt = [...el].find((r) => r.value === String(v));
      if (opt) opt.checked = true;
    } else if (el.type === "checkbox") {
      el.checked = Boolean(v);
    } else {
      el.value = v ?? "";
    }
  }
}

/* ---------------- Biblioteca ---------------- */

async function loadVideos(selectName) {
  state.videos = await api("/api/videos");
  renderVideoList();
  $("#video-count").textContent = state.videos.length ? `${state.videos.length}` : "";
  const target = selectName && state.videos.find((v) => v.name === selectName);
  if (target) selectVideo(target);
}

function renderVideoList() {
  const ul = $("#video-list");
  if (!state.videos.length) {
    ul.innerHTML = `<li class="muted small" style="padding:6px 4px">Aún no hay videos en <code>input/</code>.</li>`;
    return;
  }
  ul.innerHTML = state.videos.map((v) => `
    <li class="video-item ${state.current?.name === v.name ? "is-active" : ""}" data-name="${escapeHtml(v.name)}" tabindex="0">
      <div class="thumb"><video src="/media/input/${encodeURIComponent(v.name)}#t=1" preload="metadata" muted></video></div>
      <div class="video-meta">
        <div class="video-name" title="${escapeHtml(v.name)}">${escapeHtml(v.name)}</div>
        <div class="video-sub">${v.duration ? fmt(v.duration, false) : "—"} · ${v.width ? `${v.width}×${v.height}` : "?"} · ${fmtSize(v.size)}</div>
      </div>
    </li>`).join("");
}

$("#video-list").addEventListener("click", (e) => {
  const li = e.target.closest(".video-item");
  if (!li) return;
  const v = state.videos.find((x) => x.name === li.dataset.name);
  if (v) selectVideo(v);
});
$("#video-list").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && e.target.classList.contains("video-item")) e.target.click();
});

function uploadFile(file) {
  if (!file) return;
  const bar = $("#upload-bar");
  bar.hidden = false;
  bar.firstElementChild.style.width = "0%";
  const fd = new FormData();
  fd.append("file", file);
  const xhr = new XMLHttpRequest();
  xhr.open("POST", "/api/videos");
  xhr.upload.onprogress = (e) => {
    if (e.lengthComputable) bar.firstElementChild.style.width = `${(e.loaded / e.total) * 100}%`;
  };
  xhr.onload = async () => {
    bar.hidden = true;
    if (xhr.status >= 200 && xhr.status < 300) {
      const v = JSON.parse(xhr.responseText);
      toast(`“${v.name}” subido`, { type: "success" });
      await loadVideos(v.name);
      if ($("#autopilot-on-upload").checked) startAutopilot(v.name);
    } else {
      let msg = "No se pudo subir el video";
      try { msg = JSON.parse(xhr.responseText).detail || msg; } catch (_) { /* respuesta sin JSON */ }
      toast(msg, { type: "error" });
    }
  };
  xhr.onerror = () => { bar.hidden = true; toast("Error de red al subir", { type: "error" }); };
  xhr.send(fd);
}

const dropzone = $("#dropzone");
$("#file-input").addEventListener("change", (e) => { uploadFile(e.target.files[0]); e.target.value = ""; });
["dragenter", "dragover"].forEach((ev) => document.addEventListener(ev, (e) => {
  e.preventDefault();
  dropzone.classList.add("is-over");
}));
["dragleave", "drop"].forEach((ev) => document.addEventListener(ev, (e) => {
  e.preventDefault();
  if (ev === "dragleave" && e.relatedTarget) return;
  dropzone.classList.remove("is-over");
}));
document.addEventListener("drop", (e) => uploadFile(e.dataTransfer?.files?.[0]));

/* ---------------- Reproductor ---------------- */

const player = $("#player");

function selectVideo(v) {
  if (state.current) state.ranges[state.current.name] = { start: state.start, end: state.end };
  state.current = v;
  state.transcript = null;
  state.words = [];
  state.subtitleCache = null;
  state.selectedHighlight = null;
  state.stopAtEnd = false;
  state.wave = null;
  state.zoomWin = null;
  state.track = null;
  state.trackKey = "";

  $("#stage-empty").hidden = true;
  $("#stage-body").hidden = false;
  renderVideoList();

  player.src = `/media/input/${encodeURIComponent(v.name)}`;
  state.duration = v.duration || 0;
  const saved = state.ranges[v.name];
  setRange(saved ? saved.start : 0, saved ? saved.end : Math.min(state.duration || 30, 30));

  loadTranscript();
  loadWaveform(v);
  scheduleSmartTrack();
  renderHighlights();
  updateRenderButton();
}

let trackTimer = null;
function scheduleSmartTrack() {
  clearTimeout(trackTimer);
  if (!state.current || currentMode() !== "smart_crop") return;
  trackTimer = setTimeout(loadSmartTrack, 350);
}

async function loadSmartTrack() {
  const v = state.current;
  if (!v || currentMode() !== "smart_crop") return;
  const aspect = form.elements.aspect.value || "9:16";
  const key = `${v.name}|${state.start.toFixed(2)}|${state.end.toFixed(2)}|${aspect}`;
  if (state.trackKey === key) return;
  state.trackKey = key;
  try {
    const res = await api(
      `/api/track?video=${encodeURIComponent(v.name)}&start=${state.start}&end=${state.end}&aspect=${encodeURIComponent(aspect)}`
    );
    if (state.current !== v || state.trackKey !== key) return;
    state.track = res;
    state.previewDirty = true;
    updatePreviewCaption();
  } catch (_) {
    if (state.trackKey === key) state.track = null;
  }
}

function evaluateTrackX(track, tRel) {
  const kfs = track?.keyframes;
  if (!kfs?.length) return null;
  if (kfs.length === 1 || tRel <= kfs[0].t) return kfs[0].x;
  const panDur = track.pan_duration || 0.45;
  for (let i = 0; i < kfs.length - 1; i++) {
    const a = kfs[i], b = kfs[i + 1];
    if (tRel < b.t) {
      const panStart = Math.max(a.t, Number((b.t - panDur).toFixed(2)));
      if (tRel < panStart || panStart >= b.t || a.x === b.x) return a.x;
      return a.x + (b.x - a.x) * ((tRel - panStart) / (b.t - panStart));
    }
  }
  return kfs[kfs.length - 1].x;
}

async function loadWaveform(v) {
  try {
    const res = await api(`/api/waveform?video=${encodeURIComponent(v.name)}`);
    if (state.current !== v) return;
    state.wave = Uint8Array.from(atob(res.peaks), (c) => c.charCodeAt(0));
    state.waveRate = res.rate;
    drawOverviewWave();
    state.zoomDirty = true;
  } catch (_) { /* sin audio o sin ffmpeg: la línea de tiempo funciona igual */ }
}

player.addEventListener("loadedmetadata", () => {
  if (!state.duration || Math.abs(state.duration - player.duration) > 0.5) {
    state.duration = player.duration;
    const saved = state.ranges[state.current?.name];
    setRange(saved ? saved.start : 0, saved ? saved.end : Math.min(player.duration, 30));
  }
  $("#t-total").textContent = fmt(state.duration);
  player.currentTime = state.start;
  state.previewDirty = true;
  renderRegions();
});
player.addEventListener("seeked", () => { state.previewDirty = true; state.zoomDirty = true; });
player.addEventListener("loadeddata", () => { state.previewDirty = true; });
player.addEventListener("play", () => $("#btn-play").classList.add("is-playing"));
player.addEventListener("pause", () => { $("#btn-play").classList.remove("is-playing"); state.previewDirty = true; });

function togglePlay() {
  if (!state.current) return;
  if (player.paused) {
    state.stopAtEnd = false;
    player.play();
  } else {
    player.pause();
  }
}

function playRange() {
  if (!state.current) return;
  player.currentTime = state.start;
  state.stopAtEnd = true;
  player.play();
}

function seek(t) {
  player.currentTime = clamp(t, 0, state.duration || 0);
  state.previewDirty = true;
  state.zoomDirty = true;
}

$("#btn-play").addEventListener("click", togglePlay);
$("#btn-play-range").addEventListener("click", playRange);
$("#btn-mark-in").addEventListener("click", () => markIn());
$("#btn-mark-out").addEventListener("click", () => markOut());
player.addEventListener("click", togglePlay);

function markIn(t = player.currentTime) {
  if (snapEnabled()) t = snapTime(t, "in", 0.35);
  const end = t >= state.end - MIN_CLIP ? Math.min(state.duration, t + 30) : state.end;
  setRange(t, end);
}
function markOut(t = player.currentTime) {
  if (snapEnabled()) t = snapTime(t, "out", 0.35);
  const start = t <= state.start + MIN_CLIP ? Math.max(0, t - 30) : state.start;
  setRange(start, t);
}

/* ---------------- Rango + línea de tiempo ---------------- */

const timeline = $("#timeline");
const tlRange = $("#tl-range");
const inStart = $("#in-start");
const inEnd = $("#in-end");

function setRange(start, end) {
  const d = state.duration || Math.max(end, 1);
  start = clamp(start, 0, d - MIN_CLIP);
  end = clamp(end, start + MIN_CLIP, d);
  state.start = Math.round(start * 100) / 100;
  state.end = Math.round(end * 100) / 100;
  state.subtitleCache = null;
  state.previewDirty = true;
  state.zoomDirty = true;
  if (!zoomDrag) state.zoomWin = null;
  renderRange();
  renderTranscriptRange();
  scheduleSmartTrack();
}

/* ---------------- Ajuste a palabras / frases ---------------- */

const LEAD_IN = 0.08;   // margen antes de la primera palabra para no comerse el ataque
const TAIL_OUT = 0.15;  // margen tras la última palabra

const snapEnabled = (e) => $("#snap-toggle").checked && state.words.length && !e?.altKey;

/** Pega `t` al inicio (edge 'in') o fin (edge 'out') de la palabra más cercana dentro de `threshold` s. */
function snapTime(t, edge, threshold) {
  let best = null, bestD = threshold;
  for (const w of state.words) {
    const target = edge === "in" ? w.start - LEAD_IN : w.end + TAIL_OUT;
    const d = Math.abs(target - t);
    if (d < bestD) { bestD = d; best = target; }
  }
  return best === null ? t : clamp(best, 0, state.duration);
}

/** Amplía el rango para que empiece y termine en frases completas. */
function snapToSentences() {
  const segs = state.transcript?.segments || [];
  if (!segs.length) { toast("Transcribe el video para ajustar a frases completas"); return; }
  const first = segs.find((s) => s.end > state.start + 0.05) || segs[segs.length - 1];
  const last = [...segs].reverse().find((s) => s.start < state.end - 0.05) || segs[0];
  const start = Math.max(0, (first.words?.[0]?.start ?? first.start) - LEAD_IN);
  const end = Math.min(state.duration, (last.words?.at(-1)?.end ?? last.end) + TAIL_OUT);
  if (end <= start) return;
  setRange(start, end);
  seek(state.start);
  toast(`Rango ajustado: ${fmt(state.start)} → ${fmt(state.end)}`, { type: "success", timeout: 2500 });
}
$("#btn-snap-sentences").addEventListener("click", snapToSentences);

function renderRange() {
  const d = state.duration || 1;
  tlRange.style.left = `${(state.start / d) * 100}%`;
  tlRange.style.width = `${((state.end - state.start) / d) * 100}%`;
  if (document.activeElement !== inStart) inStart.value = fmt(state.start);
  if (document.activeElement !== inEnd) inEnd.value = fmt(state.end);
  inStart.classList.remove("is-invalid");
  inEnd.classList.remove("is-invalid");

  const len = state.end - state.start;
  $("#duration-val").textContent = `${len.toFixed(1)} s`;
  const badge = $("#duration-badge");
  const hint = $("#duration-hint");
  badge.classList.toggle("is-warn", len > 60 && len <= 180);
  badge.classList.toggle("is-bad", len > 180);
  if (len < 5) hint.textContent = "Muy corto: los clips de 15–60 s suelen funcionar mejor.";
  else if (len <= 60) hint.textContent = "Duración ideal para Shorts, Reels y TikTok.";
  else if (len <= 180) hint.textContent = "Más de 60 s: válido en TikTok, pero Shorts lo limita.";
  else hint.textContent = "Clip largo: el render y la transcripción tardarán más.";
}

function commitTimeInput(input, which) {
  const t = parseTime(input.value);
  if (t === null) { input.classList.add("is-invalid"); return; }
  if (which === "start") setRange(t, Math.max(state.end, t + MIN_CLIP));
  else setRange(Math.min(state.start, t - MIN_CLIP), t);
  seek(which === "start" ? state.start : state.end);
}
for (const [input, which] of [[inStart, "start"], [inEnd, "end"]]) {
  input.addEventListener("change", () => commitTimeInput(input, which));
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") { input.blur(); } });
  input.addEventListener("blur", () => renderRange());
}

function timeFromX(clientX) {
  const r = timeline.getBoundingClientRect();
  return clamp((clientX - r.left) / r.width, 0, 1) * (state.duration || 0);
}

let drag = null;
timeline.addEventListener("pointerdown", (e) => {
  if (!state.current) return;
  const handle = e.target.closest(".tl-handle");
  const t = timeFromX(e.clientX);
  if (handle) drag = { type: handle.dataset.handle };
  else if (e.target === tlRange) drag = { type: "move", offset: t - state.start, len: state.end - state.start };
  else { drag = { type: "scrub" }; seek(t); }
  timeline.setPointerCapture(e.pointerId);
  tlRange.classList.toggle("is-dragging", drag.type === "move");
});
timeline.addEventListener("pointermove", (e) => {
  const t = timeFromX(e.clientX);
  const hover = $("#tl-hover");
  const r = timeline.getBoundingClientRect();
  hover.style.left = `${clamp(e.clientX - r.left, 0, r.width)}px`;
  hover.textContent = fmt(t);
  if (!drag) return;
  const pxSec = (8 / r.width) * (state.duration || 0);
  if (drag.type === "in") {
    const s = snapEnabled(e) ? snapTime(t, "in", pxSec) : t;
    setRange(Math.min(s, state.end - MIN_CLIP), state.end); seek(state.start);
  } else if (drag.type === "out") {
    const s = snapEnabled(e) ? snapTime(t, "out", pxSec) : t;
    setRange(state.start, Math.max(s, state.start + MIN_CLIP)); seek(state.end);
  }
  else if (drag.type === "move") {
    const s = clamp(t - drag.offset, 0, state.duration - drag.len);
    setRange(s, s + drag.len);
    seek(state.start);
  } else seek(t);
});
const endDrag = () => { drag = null; tlRange.classList.remove("is-dragging"); };
timeline.addEventListener("pointerup", endDrag);
timeline.addEventListener("pointercancel", endDrag);

function renderSpeechTrack() {
  const host = $("#tl-speech");
  const d = state.duration || 1;
  host.innerHTML = (state.transcript?.segments || [])
    .map((s) => `<i style="left:${(s.start / d) * 100}%;width:${Math.max(0.15, ((s.end - s.start) / d) * 100)}%"></i>`)
    .join("");
}

/* ---------------- Forma de onda + línea de tiempo ampliada ---------------- */

/** Ajusta el buffer del canvas a su tamaño en pantalla (nítido en pantallas HiDPI). */
function fitCanvas(cv) {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(cv.clientWidth * dpr), h = Math.round(cv.clientHeight * dpr);
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  return dpr;
}

/** Pico máximo de audio (0..1) entre t0 y t1. */
function peakBetween(t0, t1) {
  const wave = state.wave;
  if (!wave?.length) return 0;
  const a = clamp(Math.floor(t0 * state.waveRate), 0, wave.length - 1);
  const b = clamp(Math.ceil(t1 * state.waveRate), a + 1, wave.length);
  let m = 0;
  for (let i = a; i < b; i++) if (wave[i] > m) m = wave[i];
  return m / 255;
}

function drawWave(c, x0, width, h, t0, t1, colorFor) {
  const step = 2 * (window.devicePixelRatio || 1);
  for (let x = 0; x < width; x += step) {
    const ta = t0 + ((x) / width) * (t1 - t0);
    const tb = t0 + ((x + step) / width) * (t1 - t0);
    const p = Math.max(0.02, peakBetween(ta, tb));
    c.fillStyle = colorFor(ta);
    const bh = p * h;
    c.fillRect(x0 + x, (h - bh) / 2, Math.max(1, step - 1), bh);
  }
}

function drawOverviewWave() {
  const cv = $("#tl-wave");
  fitCanvas(cv);
  const c = cv.getContext("2d");
  c.clearRect(0, 0, cv.width, cv.height);
  if (!state.wave || !state.duration) return;
  drawWave(c, 0, cv.width, cv.height, 0, state.duration, () => "#8a93a3");
}

const zoomCv = $("#zoom");
const zctx = zoomCv.getContext("2d");
let zoomDrag = null;

/** Ventana visible: el rango del clip con margen a ambos lados. Se congela mientras se arrastra. */
function zoomWindow() {
  if (state.zoomWin) return state.zoomWin;
  const len = state.end - state.start;
  const pad = Math.max(1.5, len * 0.15);
  state.zoomWin = { w0: Math.max(0, state.start - pad), w1: Math.min(state.duration || state.end, state.end + pad) };
  return state.zoomWin;
}

function drawZoom() {
  const dpr = fitCanvas(zoomCv);
  const W = zoomCv.width, H = zoomCv.height, c = zctx;
  c.clearRect(0, 0, W, H);
  if (!state.current || !state.duration) return;
  const { w0, w1 } = zoomWindow();
  const X = (t) => ((t - w0) / (w1 - w0)) * W;
  const xs = X(state.start), xe = X(state.end);
  const rulerH = 16 * dpr, wordsH = 22 * dpr, waveTop = rulerH, waveH = H - rulerH - wordsH;

  // Fondo del rango seleccionado
  c.fillStyle = "rgba(255,210,63,0.07)";
  c.fillRect(xs, 0, xe - xs, H);

  // Regla de tiempo
  const span = w1 - w0;
  const stepS = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300].find((s) => (s / span) * W > 70 * dpr) || 600;
  c.font = `${10 * dpr}px ui-monospace, monospace`;
  c.textBaseline = "top";
  for (let t = Math.ceil(w0 / stepS) * stepS; t <= w1; t += stepS) {
    const x = X(t);
    c.fillStyle = "#2c323c";
    c.fillRect(x, rulerH - 5 * dpr, 1, 5 * dpr);
    c.fillStyle = "#6c7480";
    c.fillText(fmt(t, stepS < 1), x + 3 * dpr, 2 * dpr);
  }

  // Forma de onda (más intensa dentro del rango)
  c.save();
  c.translate(0, waveTop);
  drawWave(c, 0, W, waveH, w0, w1, (t) => (t >= state.start && t <= state.end ? "#ffd23f" : "#4b5361"));
  c.restore();

  // Palabras con su duración real: permite cortar justo entre dos palabras
  const pxPerSec = W / span;
  c.font = `${11 * dpr}px Inter, system-ui, sans-serif`;
  c.textBaseline = "middle";
  const wy = H - wordsH + 3 * dpr, wh = wordsH - 6 * dpr;
  for (const w of state.words) {
    if (w.end < w0 || w.start > w1) continue;
    const x0 = X(w.start), x1 = X(w.end);
    const inside = w.end > state.start && w.start < state.end;
    c.fillStyle = inside ? "rgba(255,210,63,0.18)" : "rgba(255,255,255,0.05)";
    c.fillRect(x0, wy, Math.max(1, x1 - x0 - 1 * dpr), wh);
    // Solo se rotulan las palabras que caben enteras; el resto se ve al pasar el ratón
    if (pxPerSec > 25 * dpr && c.measureText(w.word).width + 5 * dpr < x1 - x0) {
      c.fillStyle = inside ? "#f3f4f6" : "#7f8894";
      c.fillText(w.word, x0 + 3 * dpr, wy + wh / 2);
    }
  }

  // Asas de inicio y fin
  for (const [x, color] of [[xs, "#3ddc97"], [xe, "#ff6b6b"]]) {
    c.fillStyle = color;
    c.fillRect(x - 1 * dpr, 0, 2 * dpr, H);
    c.beginPath();
    c.roundRect(x - 5 * dpr, H / 2 - 14 * dpr, 10 * dpr, 28 * dpr, 3 * dpr);
    c.fill();
  }

  // Cabezal de reproducción
  const t = player.currentTime || 0;
  if (t >= w0 && t <= w1) {
    c.fillStyle = "#fff";
    c.fillRect(X(t) - 0.5 * dpr, 0, 1.5 * dpr, H);
  }
}

function zoomTimeAt(clientX) {
  const r = zoomCv.getBoundingClientRect();
  const { w0, w1 } = zoomWindow();
  return { t: w0 + clamp((clientX - r.left) / r.width, 0, 1) * (w1 - w0), r, w0, w1 };
}

function zoomHit(clientX) {
  const { r, w0, w1 } = zoomTimeAt(clientX);
  const x = clientX - r.left;
  const X = (t) => ((t - w0) / (w1 - w0)) * r.width;
  if (Math.abs(x - X(state.start)) <= 8) return "in";
  if (Math.abs(x - X(state.end)) <= 8) return "out";
  return null;
}

zoomCv.addEventListener("pointerdown", (e) => {
  if (!state.current) return;
  const hit = zoomHit(e.clientX);
  zoomDrag = { type: hit || "scrub" };
  zoomCv.setPointerCapture(e.pointerId);
  if (!hit) seek(zoomTimeAt(e.clientX).t);
});
zoomCv.addEventListener("pointermove", (e) => {
  if (!state.current) return;
  const { t, r, w0, w1 } = zoomTimeAt(e.clientX);
  const tip = $("#zoom-tip");
  const word = state.words.find((w) => t >= w.start && t <= w.end);
  tip.hidden = false;
  tip.style.left = `${clamp(e.clientX - r.left, 40, r.width - 40)}px`;
  tip.innerHTML = word ? `${escapeHtml(word.word)}<span>${fmt(word.start)}</span>` : `<span>${fmt(t)}</span>`;
  if (!zoomDrag) { zoomCv.style.cursor = zoomHit(e.clientX) ? "ew-resize" : "crosshair"; return; }
  const pxSec = (8 / r.width) * (w1 - w0);
  if (zoomDrag.type === "in") {
    const s = snapEnabled(e) ? snapTime(t, "in", pxSec) : t;
    setRange(Math.min(s, state.end - MIN_CLIP), state.end); seek(state.start);
  } else if (zoomDrag.type === "out") {
    const s = snapEnabled(e) ? snapTime(t, "out", pxSec) : t;
    setRange(state.start, Math.max(s, state.start + MIN_CLIP)); seek(state.end);
  } else seek(t);
});
const endZoomDrag = () => {
  if (!zoomDrag) return;
  zoomDrag = null;
  state.zoomWin = null;   // recalcula la ventana con el rango nuevo
  state.zoomDirty = true;
};
zoomCv.addEventListener("pointerup", endZoomDrag);
zoomCv.addEventListener("pointerleave", () => { $("#zoom-tip").hidden = true; });
zoomCv.addEventListener("pointercancel", endZoomDrag);

new ResizeObserver(() => { drawOverviewWave(); state.zoomDirty = true; }).observe($("#timeline"));

/* ---------------- Atajos de teclado ---------------- */

document.addEventListener("keydown", (e) => {
  const tag = e.target.tagName;
  if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || e.metaKey || e.ctrlKey || e.altKey) return;
  if (!state.current || $("#view-editor").hidden) return;
  const step = e.shiftKey ? 5 : 1;
  switch (e.key) {
    case " ": e.preventDefault(); togglePlay(); break;
    case "i": case "I": markIn(); break;
    case "o": case "O": markOut(); break;
    case "p": case "P": playRange(); break;
    case "f": case "F": snapToSentences(); break;
    case "ArrowLeft": e.preventDefault(); seek(player.currentTime - step); break;
    case "ArrowRight": e.preventDefault(); seek(player.currentTime + step); break;
    default: return;
  }
});

/* ---------------- Transcripción ---------------- */

function activeJobFor(kind, video) {
  return state.jobs.find((j) => j.kind === kind && j.request.video === video && (j.status === "queued" || j.status === "running"));
}

/** Velocidad medida en este PC de punta a punta (extraer audio + modelo): segundos de audio por segundo. */
const TRANSCRIBE_SPEED = {
  cpu: { fast: 14, small: 3.2 },
  gpu: { fast: 30, small: 8.4 }, // AMD Radeon RX 6600 con whisper.cpp + Vulkan
};
let systemInfo = { resolved_engine: "cpu", gpu: { available: false } };

/** Motor que se usará con la opción elegida en "Opciones avanzadas". */
function effectiveEngine() {
  const choice = form.elements.engine?.value || "auto";
  if (choice === "cpu") return "cpu";
  if (choice === "gpu") return systemInfo.gpu.available ? "gpu" : "cpu";
  return systemInfo.resolved_engine;
}

async function loadSystemInfo() {
  try { systemInfo = await api("/api/system"); } catch (_) { return; }
  const status = $("#engine-status");
  status.textContent = systemInfo.gpu.available ? `· GPU: ${systemInfo.gpu.name}` : "· sin GPU configurada";
  const gpuOpt = form.elements.engine.querySelector("option[value=gpu]");
  gpuOpt.disabled = !systemInfo.gpu.available;
  gpuOpt.textContent = systemInfo.gpu.available ? `GPU (${systemInfo.gpu.name})` : "GPU (no disponible)";
}

function estimateLabel(kind) {
  const speed = TRANSCRIBE_SPEED[effectiveEngine()][kind];
  const dur = state.duration || state.current?.duration;
  if (!speed || !dur) return "";
  const sec = dur / speed;
  return ` · ~${sec < 90 ? `${Math.max(5, Math.round(sec / 5) * 5)} s` : `${Math.round(sec / 60)} min`}`;
}

async function loadTranscript() {
  const v = state.current;
  if (!v) return;
  const { model, language } = getSettings();
  renderTranscript();
  try {
    const res = await api(`/api/transcript?video=${encodeURIComponent(v.name)}&model=${model}&language=${language}`);
    if (state.current !== v) return;
    state.transcript = res.transcript;
    state.transcriptDraft = Boolean(res.draft);
    state.words = (res.transcript?.segments || []).flatMap((s) =>
      s.words?.length ? s.words : s.text.split(/\s+/).filter(Boolean).map((w, i, arr) => {
        const step = (s.end - s.start) / arr.length;
        return { word: w, start: s.start + i * step, end: s.start + (i + 1) * step };
      }));
    state.subtitleCache = null;
    state.previewDirty = true;
    state.zoomDirty = true;
  } catch (err) {
    toast(`No se pudo leer la transcripción: ${err.message}`, { type: "error" });
  }
  renderTranscript();
  renderSpeechTrack();
}

function renderTranscript() {
  const body = $("#transcript-body");
  const v = state.current;
  const has = Boolean(state.transcript?.segments?.length);
  $("#transcript-toolbar").hidden = !has;
  $("#transcript-help").hidden = !has;

  if (!has) {
    const job = v && ["transcribe", "highlights", "auto"].map((k) => activeJobFor(k, v.name)).find(Boolean);
    if (job) {
      body.innerHTML = `
        <div class="empty-box">
          ${progressBar(job)}
          <strong>${escapeHtml(job.stage)}${job.progress != null ? ` · ${Math.round(job.progress * 100)}%` : "…"}</strong>
          <p class="muted small">Faster-Whisper corre en tu CPU; un video de 10 min suele tardar unos minutos con el modelo “small”.</p>
        </div>`;
      return;
    }
    const empty = state.transcript && !state.transcript.segments.length;
    const { model } = getSettings();
    body.innerHTML = `
      <div class="empty-box">
        <strong>${empty ? "No se detectó voz en este video" : "Este video aún no está transcrito"}</strong>
        <p class="muted small">Transcribirlo te permite navegar por frases, ver los subtítulos en la vista previa y buscar los mejores momentos. No es obligatorio: al crear un clip se transcribe con calidad solo ese fragmento.</p>
        <div class="layout-row" style="justify-content:center">
          ${model !== "tiny" ? `<button class="btn primary" id="btn-transcribe-fast">Transcripción rápida${estimateLabel("fast")}</button>` : ""}
          <button class="btn ${model === "tiny" ? "primary" : "ghost"}" id="btn-transcribe">Con calidad (${escapeHtml(model)})${estimateLabel(model)}</button>
        </div>
        ${model !== "tiny" ? `<p class="muted small">La rápida usa el modelo “tiny”: ideal para navegar y elegir momentos. Los subtítulos de cada clip se hacen igualmente con “${escapeHtml(model)}”.</p>` : ""}
      </div>`;
    $("#btn-transcribe").onclick = () => startJob("transcribe");
    $("#btn-transcribe-fast")?.addEventListener("click", () => startJob("transcribe", { fast: true }));
    return;
  }

  const q = $("#transcript-search").value.trim().toLowerCase();
  const segs = state.transcript.segments.filter((s) => !q || s.text.toLowerCase().includes(q));
  if (!segs.length) {
    body.innerHTML = `<p class="muted small" style="padding:10px">Sin resultados para “${escapeHtml(q)}”.</p>`;
    return;
  }
  const re = q ? new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi") : null;
  body.innerHTML = draftBanner() + segs.map((s) => {
    const text = escapeHtml(s.text);
    return `
      <div class="seg" data-id="${s.id}" data-start="${s.start}" data-end="${s.end}">
        <span class="seg-time">${fmt(s.start, false)}</span>
        <span class="seg-text">${re ? text.replace(re, (m) => `<mark>${m}</mark>`) : text}</span>
        <span class="seg-actions">
          ${state.transcriptDraft ? "" : `<button class="btn sm ghost" data-act="edit" title="Corregir el texto de esta frase">Editar</button>`}
          <button class="btn sm ghost" data-act="in" title="Usar como inicio del clip"><span class="marker in"></span>Inicio</button>
          <button class="btn sm ghost" data-act="out" title="Usar como fin del clip"><span class="marker out"></span>Fin</button>
        </span>
      </div>`;
  }).join("");
  renderTranscriptRange();
}

/** Aviso cuando lo que se ve es el borrador de la pasada rápida. */
function draftBanner() {
  if (!state.transcriptDraft) return "";
  const { model } = getSettings();
  const job = activeJobFor("transcribe", state.current.name);
  const action = job
    ? `<span class="pct">${escapeHtml(job.stage)}${job.progress != null ? ` · ${Math.round(job.progress * 100)}%` : "…"}</span>`
    : `<button class="btn sm" id="btn-transcribe-quality">Transcribir todo con calidad${estimateLabel(model)}</button>`;
  return `
    <div class="draft-banner">
      <span><strong>Borrador rápido</strong> · puede tener errores. Sirve para navegar y elegir momentos; los subtítulos de cada clip se transcriben con “${escapeHtml(model)}” al renderizar.</span>
      ${action}
    </div>`;
}

$("#transcript-body").addEventListener("click", (e) => {
  if (e.target.id === "btn-transcribe-quality") { e.stopPropagation(); startJob("transcribe"); }
}, true);

function renderTranscriptRange() {
  for (const el of $$("#transcript-body .seg")) {
    const s = Number(el.dataset.start), e = Number(el.dataset.end);
    el.classList.toggle("in-range", e > state.start && s < state.end);
  }
}

$("#transcript-body").addEventListener("click", (e) => {
  const seg = e.target.closest(".seg");
  if (!seg || seg.classList.contains("is-editing")) return;
  const s = Number(seg.dataset.start), en = Number(seg.dataset.end);
  const act = e.target.closest("[data-act]")?.dataset.act;
  if (act === "edit") editSegment(seg);
  else if (act === "in") { markIn(s); seek(s); }
  else if (act === "out") { markOut(en); seek(Math.max(state.start, en - 2)); }
  else if (e.shiftKey) {
    // Shift+clic: extiende el rango hasta incluir esta frase
    if (s < state.start) setRange(s, state.end); else setRange(state.start, en);
  } else seek(s);
});
$("#transcript-search").addEventListener("input", renderTranscript);
$("#transcript-body").addEventListener("dblclick", (e) => {
  const seg = e.target.closest(".seg");
  if (!seg || e.target.closest(".seg-actions")) return;
  if (state.transcriptDraft) {
    toast("El borrador rápido no se edita: los subtítulos finales se transcriben con calidad. Transcribe todo con calidad para corregir frases.");
    return;
  }
  editSegment(seg);
});

/** Edición en línea: Enter guarda, Esc cancela. El texto corregido se usa en la vista previa y el render. */
function editSegment(segEl) {
  const id = Number(segEl.dataset.id);
  const seg = state.transcript.segments.find((s) => s.id === id);
  if (!seg || segEl.classList.contains("is-editing")) return;
  player.pause();
  segEl.classList.add("is-editing");
  const textEl = segEl.querySelector(".seg-text");
  const ta = document.createElement("textarea");
  ta.className = "seg-edit";
  ta.value = seg.text;
  ta.rows = 1;
  textEl.replaceChildren(ta);
  const autosize = () => { ta.style.height = "auto"; ta.style.height = `${ta.scrollHeight}px`; };
  autosize();
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);

  let done = false;
  const finish = async (save) => {
    if (done) return;
    done = true;
    const text = ta.value.replace(/\s+/g, " ").trim();
    if (!save || text === seg.text) { renderTranscript(); return; }
    const { model, language } = getSettings();
    try {
      await api("/api/transcript/segment", {
        method: "PUT",
        body: JSON.stringify({ video: state.current.name, model, language, segment_id: id, text }),
      });
      toast("Subtítulo corregido", { type: "success", timeout: 2000 });
      await loadTranscript();
    } catch (err) {
      toast(`No se pudo guardar: ${err.message}`, { type: "error" });
      renderTranscript();
    }
  };
  ta.addEventListener("input", autosize);
  ta.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); finish(true); }
    if (e.key === "Escape") { e.preventDefault(); finish(false); }
  });
  ta.addEventListener("blur", () => finish(true));
}

/* ---------------- Diccionario de correcciones ---------------- */

const dictDialog = $("#dict-dialog");

async function loadCorrections() {
  try { state.corrections = await api("/api/corrections"); } catch (_) { state.corrections = {}; }
  $("#dict-count").textContent = Object.keys(state.corrections).length;
}

function dictRow(from = "", to = "") {
  const row = document.createElement("div");
  row.className = "dict-row";
  row.innerHTML = `
    <input type="text" class="dict-from" placeholder="chat gpt" value="${escapeHtml(from)}">
    <input type="text" class="dict-to" placeholder="(eliminar)" value="${escapeHtml(to)}">
    <button type="button" class="btn sm ghost danger" title="Quitar regla" aria-label="Quitar regla">✕</button>`;
  row.querySelector("button").onclick = () => row.remove();
  return row;
}

$("#btn-dictionary").addEventListener("click", () => {
  const rows = $("#dict-rows");
  rows.replaceChildren(...Object.entries(state.corrections).map(([k, v]) => dictRow(k, v)));
  if (!rows.children.length) {
    rows.append(dictRow("chat gpt", "ChatGPT"), dictRow("eh", ""));
  }
  dictDialog.showModal();
});
$("#dict-add").addEventListener("click", () => {
  const row = dictRow();
  $("#dict-rows").append(row);
  row.querySelector("input").focus();
});
dictDialog.addEventListener("close", async () => {
  if (dictDialog.returnValue !== "save") return;
  const rules = {};
  for (const row of $$(".dict-row", dictDialog)) {
    const from = row.querySelector(".dict-from").value.trim();
    if (from) rules[from] = row.querySelector(".dict-to").value.trim();
  }
  try {
    state.corrections = await api("/api/corrections", { method: "PUT", body: JSON.stringify(rules) });
    $("#dict-count").textContent = Object.keys(state.corrections).length;
    toast("Diccionario guardado: se aplicará en todos los clips", { type: "success" });
    if (state.current) loadTranscript();
  } catch (err) {
    toast(`No se pudo guardar: ${err.message}`, { type: "error" });
  }
});

let lastCurrentSeg = null;
function updateCurrentSegment(t) {
  const segs = $$("#transcript-body .seg");
  const cur = segs.find((el) => t >= Number(el.dataset.start) && t < Number(el.dataset.end)) || null;
  if (cur === lastCurrentSeg) return;
  lastCurrentSeg?.classList.remove("is-current");
  cur?.classList.add("is-current");
  lastCurrentSeg = cur;
  if (cur && !player.paused && $("#follow-toggle").checked) {
    const box = $("#transcript-body");
    const top = cur.offsetTop - box.offsetTop;
    if (top < box.scrollTop || top > box.scrollTop + box.clientHeight - cur.offsetHeight) {
      box.scrollTo({ top: top - box.clientHeight / 3, behavior: "smooth" });
    }
  }
}

/* ---------------- Mejores momentos ---------------- */

function renderHighlights() {
  const body = $("#highlights-body");
  const v = state.current;
  if (!v) { body.innerHTML = ""; return; }
  const job = activeJobFor("highlights", v.name) || activeJobFor("auto", v.name);
  $("#btn-find-highlights").disabled = Boolean(job);
  $("#btn-autopilot").disabled = Boolean(job);
  $("#autopilot-desc").textContent = autopilotSummary();
  if (job) {
    const pct = job.progress != null ? ` · ${Math.round(job.progress * 100)}%` : "…";
    body.innerHTML = `<div class="empty-box">${progressBar(job)}<strong>${escapeHtml(job.stage)}${pct}</strong><p class="muted small">${job.kind === "auto" ? "El piloto automático creará los clips sin que tengas que hacer nada más." : "Analizamos ritmo de habla, ganchos y cierres limpios para proponerte cortes."}</p></div>`;
    return;
  }
  const list = state.highlights[v.name];
  if (!list) {
    body.innerHTML = `<div class="empty-box"><strong>Encuentra los fragmentos con más potencial</strong><p class="muted small">Ajusta cuántos clips quieres y su duración, y pulsa <em>Buscar momentos</em>. Si el video no está transcrito, se transcribirá primero.</p></div>`;
    return;
  }
  if (!list.length) {
    body.innerHTML = `<div class="empty-box"><strong>No se encontraron segmentos con voz suficiente</strong><p class="muted small">Prueba con una duración mínima menor.</p></div>`;
    return;
  }
  const maxScore = Math.max(...list.map((h) => h.score), 1);
  body.innerHTML = list.map((h, i) => `
    <article class="hl-card ${state.selectedHighlight === i ? "is-selected" : ""}" data-idx="${i}">
      <div class="hl-rank">${i + 1}</div>
      <div>
        <div class="hl-hook">${escapeHtml(h.hook_suggestion || "Sin hook sugerido")}</div>
        <div class="hl-meta">
          <span class="mono">${fmt(h.start, false)} → ${fmt(h.end, false)}</span>
          <span>${h.duration.toFixed(1)} s</span>
          <span class="hl-score" title="Puntuación ${h.score.toFixed(1)}"><i><b style="width:${(h.score / maxScore) * 100}%"></b></i>${h.score.toFixed(1)}</span>
        </div>
      </div>
      <div class="hl-actions">
        <button class="btn sm ghost" data-act="preview">Ver</button>
        <button class="btn sm" data-act="use">Usar</button>
      </div>
      <p class="hl-text">${escapeHtml(h.preview_text)}</p>
      <div class="hl-tags">${h.reasons.map((r) => `<span class="tag">${escapeHtml(r)}</span>`).join("")}</div>
    </article>`).join("") + `
    <div class="hl-footer"><button class="btn primary" id="btn-render-all">Crear los ${list.length} clips</button></div>`;
  $("#btn-render-all").onclick = () => renderAllHighlights(list);
}

$("#highlights-body").addEventListener("click", (e) => {
  const card = e.target.closest(".hl-card");
  const act = e.target.closest("[data-act]")?.dataset.act;
  if (!card || !act) return;
  const idx = Number(card.dataset.idx);
  const h = state.highlights[state.current.name][idx];
  state.selectedHighlight = idx;
  setRange(h.start, h.end);
  if (act === "preview") playRange();
  else {
    form.elements.hook.value = (h.hook_suggestion || "").toUpperCase();
    form.elements.hook_duration.value = "5";
    seek(h.start);
    state.previewDirty = true;
    toast("Rango y hook aplicados. Revisa la vista previa y pulsa Crear clip.", { type: "success" });
  }
  renderHighlights();
});

$("#btn-find-highlights").addEventListener("click", () => {
  startJob("highlights", {
    count: Number($("#hl-count").value) || 3,
    min_duration: Number($("#hl-min").value) || 20,
    max_duration: Number($("#hl-max").value) || 58,
  });
});

const MODE_LABEL = {
  smart_crop: "seguir rostro",
  blur_bg: "fondo difuminado",
  split_screen: "pantalla dividida",
  center_crop: "recorte central",
  manual_crop: "encuadre manual",
  fit_color: "encajar en color",
  stack: "cámara + pantalla",
  pip: "imagen en imagen",
};

function autopilotParams() {
  return {
    count: clamp(Number($("#hl-count").value) || 3, 1, 10),
    min_duration: Number($("#hl-min").value) || 20,
    max_duration: Number($("#hl-max").value) || 58,
  };
}

function autopilotSummary() {
  const s = getSettings();
  const p = autopilotParams();
  return `Transcribe, elige los ${p.count} mejores momentos (${p.min_duration}–${p.max_duration} s) y crea los clips con ` +
    `${MODE_LABEL[s.mode]}, estilo ${s.style}${s.watermark ? `, ${s.watermark}` : ""} y hook automático. Sigue en segundo plano aunque cierres la pestaña.`;
}

/** Lanza el pipeline completo en el servidor con la configuración actual del panel derecho. */
async function startAutopilot(videoName) {
  const s = getSettings();
  const p = autopilotParams();
  try {
    await submitJob({
      kind: "auto", video: videoName, model: s.model, language: s.language, engine: s.engine, ...p,
      mode: s.mode, style: s.style, watermark: s.watermark || null, progress_bar: s.progress_bar, auto_hook: true, aspect: s.aspect, layout: s.layout,
    });
    toast(`Piloto automático en marcha: ${p.count} clips de “${videoName}”`, { type: "success", action: "Ver cola", onAction: () => showView("clips") });
    renderHighlights();
    renderTranscript();
  } catch (err) {
    toast(err.message, { type: "error" });
  }
}
$("#btn-autopilot").addEventListener("click", () => state.current && startAutopilot(state.current.name));
["#hl-count", "#hl-min", "#hl-max"].forEach((sel) => $(sel).addEventListener("input", () => { $("#autopilot-desc").textContent = autopilotSummary(); }));

async function renderAllHighlights(list) {
  const s = getSettings();
  for (const h of list) {
    await submitJob({
      kind: "render", video: state.current.name, model: s.model, language: s.language, engine: s.engine,
      start: h.start, end: h.end, mode: s.mode, style: s.style,
      hook: (h.hook_suggestion || "").toUpperCase() || null, hook_duration: 5,
      watermark: s.watermark || null, progress_bar: s.progress_bar, aspect: s.aspect, layout: s.layout,
    });
  }
  toast(`${list.length} clips en cola`, { type: "success", action: "Ver cola", onAction: () => showView("clips") });
}

/* ---------------- Tabs y vistas ---------------- */

$$(".tab").forEach((t) => t.addEventListener("click", () => {
  $$(".tab").forEach((x) => x.classList.toggle("is-active", x === t));
  $("#tab-transcript").hidden = t.dataset.tab !== "transcript";
  $("#tab-highlights").hidden = t.dataset.tab !== "highlights";
}));

function showView(name) {
  $$(".nav-btn").forEach((b) => b.classList.toggle("is-active", b.dataset.view === name));
  $("#view-editor").hidden = name !== "editor";
  $("#view-clips").hidden = name !== "clips";
  if (name === "clips") { player.pause(); loadOutputs(); }
}
$$(".nav-btn").forEach((b) => b.addEventListener("click", () => showView(b.dataset.view)));
$("#activity").addEventListener("click", () => showView("clips"));

/* ---------------- Estilos de subtítulos ---------------- */

async function loadPresets() {
  state.presets = await api("/api/presets");
  $("#style-list").innerHTML = Object.entries(state.presets).map(([name, p], i) => {
    const sample = p.uppercase ? "TU <b>CLIP</b>" : "Tu <b>clip</b>";
    const stroke = Math.max(1, Math.round(p.outline_width / 3));
    const shadow = `-${stroke}px -${stroke}px 0 ${p.outline_color}, ${stroke}px -${stroke}px 0 ${p.outline_color}, -${stroke}px ${stroke}px 0 ${p.outline_color}, ${stroke}px ${stroke}px 0 ${p.outline_color}`;
    return `
      <label class="style-opt">
        <input type="radio" name="style" value="${escapeHtml(name)}" ${i === 0 ? "checked" : ""}>
        <span class="style-card">
          <span class="style-sample" style="color:${p.primary_color};text-shadow:${shadow};font-weight:${p.bold ? 800 : 500}">
            <span>${sample.replace("<b>", `<b style="color:${p.highlight_color}">`)}</span>
          </span>
          <span>
            <div class="style-name">${escapeHtml(name)}</div>
            <div class="style-desc">${escapeHtml(p.description)}</div>
          </span>
        </span>
      </label>`;
  }).join("");
  restoreSettings();
}

form.addEventListener("input", (e) => {
  state.previewDirty = true;
  state.subtitleCache = null;
  saveSettings();
  if (e.target.name === "model" || e.target.name === "language") loadTranscript();
  if (e.target.name === "engine") renderTranscript();  // recalcula los tiempos estimados
  updatePreviewCaption();
  onLayoutChange();
  if (e.target.name === "mode" || e.target.name === "aspect") scheduleSmartTrack();
});
form.addEventListener("submit", (e) => e.preventDefault());

function updatePreviewCaption() {
  const mode = getSettings().mode;
  const [tw, th] = currentAspect();
  if (mode === "smart_crop") {
    const n = state.track?.keyframes?.length;
    $("#preview-caption").textContent = n
      ? `Seguimiento activo YuNet · ${n} punto${n > 1 ? "s" : ""} · ${tw}×${th}`
      : `Calculando seguimiento de rostro… · ${tw}×${th}`;
  } else {
    $("#preview-caption").textContent = `Vista previa aproximada · ${tw}×${th}`;
  }
}

/* ---------------- Vista previa 9:16 (canvas) ---------------- */

const canvas = $("#preview");
const ctx = canvas.getContext("2d");
let CW = canvas.width, CH = canvas.height;
const S = CW / 1080; // escala respecto a la resolución real
let VS = 1;          // escala vertical de márgenes (los presets están pensados para 1920 px de alto)

/** Ajusta el lienzo de la vista previa y el marco del teléfono al formato elegido. */
function applyAspect() {
  const [tw, th] = currentAspect();
  const h = Math.round(CW * (th / tw));
  if (canvas.height !== h) {
    canvas.height = CH = h;
    state.previewDirty = true;
  }
  VS = th / 1920;
  $(".phone").style.setProperty("--ar", `${tw} / ${th}`);
}

/** #RRGGBB o #AARRGGBB (alpha ASS: 00 = opaco) -> color CSS */
function cssColor(hex) {
  const c = String(hex || "").replace("#", "");
  if (c.length === 8) {
    const a = 1 - parseInt(c.slice(0, 2), 16) / 255;
    const [r, g, b] = [2, 4, 6].map((i) => parseInt(c.slice(i, i + 2), 16));
    return `rgba(${r},${g},${b},${a.toFixed(3)})`;
  }
  return `#${c}`;
}

const POWER_WORDS = new Set([
  "nunca", "siempre", "secreto", "error", "dinero", "gratis", "importante", "increíble", "mejor", "peor", "clave", "éxito", "100", "millones", "cero", "rápido", "privado", "local",
  "never", "always", "secret", "mistake", "money", "free", "important", "incredible", "insane", "best", "worst", "key", "success", "million", "millions", "zero", "faster", "private", "stop", "gpu", "ai",
]);
function isPowerWord(w) {
  if (/[!?$%]|\d/.test(w)) return true;
  return POWER_WORDS.has(w.replace(/[^\p{L}\p{N}_]+/gu, "").toLowerCase());
}

/** Réplica de _group_words_into_chunks + tiempos de generate_ass_file (tiempos relativos al inicio). */
function buildSubtitleEvents(words, preset, clipDur) {
  const chunks = [];
  let cur = [], chars = 0;
  for (const w of words) {
    if (cur.length) {
      const last = cur[cur.length - 1];
      if (w.start - last.end > 0.42 || /[.!?:;]$/.test(last.word) || cur.length >= preset.max_words_per_chunk || chars + 1 + w.word.length > preset.max_chars_per_chunk) {
        chunks.push(cur); cur = []; chars = 0;
      }
    }
    cur.push(w);
    chars += w.word.length + (chars > 0 ? 1 : 0);
  }
  if (cur.length) chunks.push(cur);

  const events = [];
  chunks.forEach((chunk, ci) => {
    chunk.forEach((w, idx) => {
      let t1;
      if (idx < chunk.length - 1) t1 = Math.max(w.end, chunk[idx + 1].start);
      else {
        const next = ci + 1 < chunks.length ? chunks[ci + 1][0].start : clipDur;
        t1 = Math.min(next, Math.max(w.end, w.start + 0.22) + 0.1);
      }
      if (t1 <= w.start) t1 = w.start + 0.12;
      events.push({ t0: w.start, t1, chunk, idx });
    });
  });
  return events;
}

function subtitleEvents(preset) {
  const key = `${state.start}|${state.end}|${preset.name}|${state.words.length}`;
  if (state.subtitleCache?.key === key) return state.subtitleCache.events;
  let words = state.words
    .filter((w) => w.end > state.start && w.start < state.end)
    .map((w) => ({ word: w.word.trim(), start: Math.max(0, w.start - state.start), end: Math.min(state.end - state.start, w.end - state.start) }))
    .filter((w) => w.word);
  const events = buildSubtitleEvents(words, preset, state.end - state.start);
  state.subtitleCache = { key, events };
  return events;
}

function fontSpec(size, bold, family) {
  return `${bold ? 800 : 500} ${size}px "${family}", "DejaVu Sans", Verdana, Arial, sans-serif`;
}

function wrapTokens(tokens, widths, space, maxW) {
  const lines = [];
  let line = [], w = 0;
  tokens.forEach((t, i) => {
    const add = (line.length ? space : 0) + widths[i];
    if (line.length && w + add > maxW) { lines.push({ items: line, width: w }); line = []; w = 0; }
    w += (line.length ? space : 0) + widths[i];
    line.push(i);
  });
  if (line.length) lines.push({ items: line, width: w });
  return lines;
}

function drawFrame(mode) {
  const vw = player.videoWidth, vh = player.videoHeight;
  const cover = (sx, sy, sw, sh, dx, dy, dw, dh) => {
    const sAspect = sw / sh, dAspect = dw / dh;
    let cw = sw, ch = sh;
    if (sAspect > dAspect) cw = sh * dAspect; else ch = sw / dAspect;
    ctx.drawImage(player, sx + (sw - cw) / 2, sy + (sh - ch) / 2, cw, ch, dx, dy, dw, dh);
  };
  const src = (r) => [r.x * vw, r.y * vh, r.w * vw, r.h * vh];
  const fit = (r, dx, dy, dw, dh) => {
    const [sx, sy, sw, sh] = src(r);
    const k = Math.min(dw / sw, dh / sh);
    ctx.drawImage(player, sx, sy, sw, sh, dx + (dw - sw * k) / 2, dy + (dh - sh * k) / 2, sw * k, sh * k);
  };
  const place = (r, how, dx, dy, dw, dh) => (how === "fit" ? fit(r, dx, dy, dw, dh) : cover(...src(r), dx, dy, dw, dh));

  if (LAYOUT_MODES.has(mode)) {
    const lay = getSettings().layout;
    const A = lay.region_a, B = lay.region_b;
    if (mode === "manual_crop") {
      cover(...src(A), 0, 0, CW, CH);
    } else if (mode === "fit_color") {
      ctx.fillStyle = lay.bg_color;
      ctx.fillRect(0, 0, CW, CH);
      fit(A, 0, 0, CW, CH);
    } else if (mode === "stack") {
      const topH = Math.round(CH * lay.split);
      ctx.fillStyle = lay.bg_color;
      ctx.fillRect(0, 0, CW, CH);
      place(A, lay.fit_a, 0, 0, CW, topH);
      place(B, lay.fit_b, 0, topH, CW, CH - topH);
    } else if (mode === "pip") {
      if (lay.fit_b === "fit") {
        ctx.save();
        ctx.filter = "blur(14px) brightness(0.7)";
        cover(...src(B), -20, -20, CW + 40, CH + 40);
        ctx.restore();
        fit(B, 0, 0, CW, CH);
      } else cover(...src(B), 0, 0, CW, CH);
      // Cámara flotante: mismas proporciones y márgenes que el render
      const cw = CW * lay.pip_size;
      const ch = lay.pip_shape === "circle" ? cw : cw * ((A.h * vh) / (A.w * vw));
      const x = lay.pip_corner[1] === "l" ? CW * 0.05 : CW - cw - CW * 0.05;
      const y = lay.pip_corner[0] === "t" ? CH * 0.07 : CH - ch - CH * 0.26;
      ctx.save();
      if (lay.pip_shape === "circle") {
        ctx.beginPath();
        ctx.arc(x + cw / 2, y + ch / 2, cw / 2, 0, Math.PI * 2);
        ctx.clip();
        cover(...src(A), x, y, cw, ch);
      } else {
        const b = 6 * S;
        ctx.fillStyle = "#fff";
        ctx.fillRect(x, y, cw, ch);
        ctx.drawImage(player, ...src(A), x + b, y + b, cw - 2 * b, ch - 2 * b);
      }
      ctx.restore();
    }
    return;
  }

  const [tw, th] = currentAspect();
  if (Math.abs(vw / vh - tw / th) < 0.05 || mode === "center_crop") {
    cover(0, 0, vw, vh, 0, 0, CW, CH);
  } else if (mode === "smart_crop") {
    const tRel = clamp((player.currentTime || 0) - state.start, 0, Math.max(0, state.end - state.start));
    const trackX = evaluateTrackX(state.track, tRel);
    if (trackX != null && state.track?.crop_width && state.track?.src_width) {
      const sx = (trackX / state.track.src_width) * vw;
      const sw = (state.track.crop_width / state.track.src_width) * vw;
      ctx.drawImage(player, clamp(sx, 0, Math.max(0, vw - sw)), 0, sw, vh, 0, 0, CW, CH);
    } else {
      cover(0, 0, vw, vh, 0, 0, CW, CH);
    }
  } else if (mode === "blur_bg") {
    ctx.save();
    ctx.filter = "blur(14px) brightness(0.72) saturate(0.85)";
    cover(0, 0, vw, vh, -20, -20, CW + 40, CH + 40);
    ctx.restore();
    const trimW = vw * 0.86;
    const fh = CW * (vh / trimW);
    ctx.drawImage(player, (vw - trimW) / 2, 0, trimW, vh, 0, (CH - fh) / 2, CW, fh);
  } else if (mode === "split_screen") {
    cover(0, 0, vw / 2, vh, 0, 0, CW, CH / 2);
    cover(vw / 2, 0, vw / 2, vh, 0, CH / 2, CW, CH / 2);
  }
}

function drawPlaceholder() {
  const g = ctx.createLinearGradient(0, 0, CW, CH);
  g.addColorStop(0, "#2a303b");
  g.addColorStop(1, "#111419");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, CW, CH);
}

function drawOverlays(t) {
  const s = getSettings();
  const preset = state.presets[s.style] || Object.values(state.presets)[0];
  const clipDur = state.end - state.start;
  const rel = t - state.start;

  // Barra de progreso
  if (s.progress_bar && state.current) {
    ctx.fillStyle = "#FFE600";
    ctx.fillRect(0, 0, clamp(rel / clipDur, 0, 1) * CW, 16 * S);
  }

  // Hook superior (estilo HookBox: caja opaca, alineado arriba, margen 210)
  if (s.hook && (!s.hook_duration || rel < s.hook_duration)) {
    const size = 56 * S, pad = 22 * S;
    ctx.font = fontSpec(size, true, preset?.font_name || "DejaVu Sans");
    const tokens = s.hook.split(/\s+/);
    const widths = tokens.map((w) => ctx.measureText(w).width);
    const lines = wrapTokens(tokens, widths, ctx.measureText(" ").width, CW - 160 * S - pad * 2);
    const lh = size * 1.2;
    let y = 210 * S * VS;
    ctx.textBaseline = "top";
    for (const line of lines) {
      const text = line.items.map((i) => tokens[i]).join(" ");
      const x = (CW - line.width) / 2;
      ctx.fillStyle = "rgba(16,16,16,0.9)";
      ctx.fillRect(x - pad, y - pad, line.width + pad * 2, lh + pad * 2 - 4 * S);
      ctx.fillStyle = "#fff";
      ctx.fillText(text, x, y + size * 0.08);
      y += lh + pad * 2 - 4 * S;
    }
  }

  // Marca de agua
  if (s.watermark) {
    ctx.font = fontSpec(38 * S, true, preset?.font_name || "DejaVu Sans");
    ctx.textBaseline = "alphabetic";
    ctx.textAlign = "center";
    ctx.lineJoin = "round";
    ctx.lineWidth = 4 * S;
    ctx.strokeStyle = "rgba(0,0,0,0.45)";
    ctx.strokeText(s.watermark, CW / 2, CH - 160 * S * VS);
    ctx.fillStyle = "rgba(255,255,255,0.62)";
    ctx.fillText(s.watermark, CW / 2, CH - 160 * S * VS);
    ctx.textAlign = "left";
  }

  // Subtítulos palabra por palabra
  if (!preset) return;
  let ev = null;
  if (state.words.length) {
    const events = subtitleEvents(preset);
    ev = events.find((e) => rel >= e.t0 && rel < e.t1) || null;
  } else {
    // Sin transcripción: muestra un bloque de ejemplo con el estilo elegido
    const demo = "Así se verán tus subtítulos aquí".split(" ").map((w, i) => ({ word: w, start: i * 0.45, end: i * 0.45 + 0.4 }));
    const events = buildSubtitleEvents(demo, preset, 3);
    const loopT = state.current && !player.paused ? ((rel % 2.7) + 2.7) % 2.7 : 0.5;
    ev = events.find((e) => loopT >= e.t0 && loopT < e.t1) || events[0];
  }
  if (!ev) return;
  drawSubtitle(ev, preset, rel);
}

function drawSubtitle(ev, preset, rel) {
  const size = preset.font_size * S;
  const tokens = ev.chunk.map((w) => (preset.uppercase ? w.word.toUpperCase() : w.word));
  ctx.font = fontSpec(size, preset.bold, preset.font_name);
  const widths = tokens.map((w) => ctx.measureText(w).width);
  const space = ctx.measureText(" ").width + 1 * S;
  const lines = wrapTokens(tokens, widths, space, CW - 120 * S);
  const lh = size * 1.12;

  let scale = 1;
  const pop = preset.pop_scale / 100;
  if (ev.idx === 0 && pop > 1 && rel - ev.t0 < 0.09 && rel >= ev.t0) {
    scale = pop - (pop - 1) * ((rel - ev.t0) / 0.09);
  }

  const bottom = CH - preset.margin_v * S * VS;
  const blockH = lines.length * lh;
  ctx.save();
  ctx.translate(CW / 2, bottom - blockH / 2);
  ctx.scale(scale, scale);
  ctx.translate(-CW / 2, -(bottom - blockH / 2));
  ctx.textBaseline = "alphabetic";
  ctx.lineJoin = "round";

  const passes = ["shadow", "outline", "fill"];
  for (const pass of passes) {
    lines.forEach((line, li) => {
      let x = (CW - line.width) / 2;
      const y = bottom - (lines.length - 1 - li) * lh - size * 0.18;
      for (const i of line.items) {
        const active = i === ev.idx;
        const bord = (preset.outline_width + (active ? 1.5 : 0)) * S * 2;
        if (pass === "shadow" && preset.shadow_depth > 0) {
          const d = preset.shadow_depth * S;
          ctx.strokeStyle = ctx.fillStyle = cssColor(preset.back_color);
          ctx.lineWidth = bord;
          ctx.strokeText(tokens[i], x + d, y + d);
          ctx.fillText(tokens[i], x + d, y + d);
        } else if (pass === "outline") {
          ctx.strokeStyle = cssColor(preset.outline_color);
          ctx.lineWidth = bord;
          ctx.strokeText(tokens[i], x, y);
        } else if (pass === "fill") {
          ctx.fillStyle = active
            ? (isPowerWord(tokens[i]) ? preset.secondary_highlight_color : preset.highlight_color)
            : preset.primary_color;
          ctx.fillText(tokens[i], x, y);
        }
        x += widths[i] + space;
      }
    });
  }
  ctx.restore();
}

function drawPreview() {
  const t = player.currentTime || 0;
  ctx.clearRect(0, 0, CW, CH);
  if (state.current && player.readyState >= 2 && player.videoWidth) drawFrame(getSettings().mode);
  else drawPlaceholder();
  drawOverlays(t);
  const outside = Boolean(state.current) && (t < state.start - 0.05 || t > state.end + 0.05);
  if ($("#preview-flag").hidden === outside) $("#preview-flag").hidden = !outside;
}

/* ---------------- Bucle de animación ---------------- */

function tick() {
  if (state.current) {
    const t = player.currentTime || 0;
    if (state.stopAtEnd && !player.paused && t >= state.end) {
      player.pause();
      state.stopAtEnd = false;
      player.currentTime = state.end;
    }
    const d = state.duration || 1;
    $("#tl-playhead").style.left = `${(t / d) * 100}%`;
    $("#t-current").textContent = fmt(t);
    updateCurrentSegment(t);
  }
  if (!player.paused || state.previewDirty) {
    drawPreview();
    state.previewDirty = false;
  }
  if (!$("#stage-body").hidden && (!player.paused || state.zoomDirty || zoomDrag)) {
    drawZoom();
    state.zoomDirty = false;
  }
  requestAnimationFrame(tick);
}

/* ---------------- Trabajos ---------------- */

async function submitJob(payload) {
  const job = await api("/api/jobs", { method: "POST", body: JSON.stringify(payload) });
  state.jobs.unshift(job);
  state.jobStatus[job.id] = job.status;
  renderJobs();
  schedulePoll(300);
  return job;
}

async function startJob(kind, extra = {}) {
  if (!state.current) return;
  const s = getSettings();
  try {
    await submitJob({ kind, video: state.current.name, model: s.model, language: s.language, engine: s.engine, ...extra });
    renderTranscript();
    renderHighlights();
  } catch (err) {
    toast(err.message, { type: "error" });
  }
}

$("#btn-render").addEventListener("click", async () => {
  if (!state.current) return;
  const s = getSettings();
  const btn = $("#btn-render");
  btn.disabled = true;
  try {
    await submitJob({
      kind: "render", video: state.current.name, model: s.model, language: s.language, engine: s.engine,
      start: state.start, end: state.end, mode: s.mode, style: s.style,
      hook: s.hook || null, hook_duration: s.hook_duration, watermark: s.watermark || null,
      progress_bar: s.progress_bar, output_name: s.output_name || null, aspect: s.aspect, layout: s.layout,
    });
    form.elements.output_name.value = "";
    toast("Clip en cola. Puedes seguir editando mientras se renderiza.", { type: "success", action: "Ver cola", onAction: () => showView("clips") });
  } catch (err) {
    toast(err.message, { type: "error" });
  } finally {
    updateRenderButton();
  }
});

function updateRenderButton() {
  const btn = $("#btn-render");
  btn.disabled = !state.current;
  const note = $("#render-note");
  if (!state.current) { note.textContent = "Elige un video para empezar"; return; }
  const pending = state.jobs.filter((j) => j.status === "queued" || j.status === "running").length;
  note.textContent = pending
    ? `${pending} trabajo${pending > 1 ? "s" : ""} en proceso · se añadirá a la cola`
    : `${fmt(state.start, false)} → ${fmt(state.end, false)} · se guarda en output/`;
}

const KIND_LABEL = { render: "Clip", transcribe: "Transcripción", highlights: "Mejores momentos", auto: "Piloto automático" };

function jobTitle(j) {
  const r = j.request;
  if (j.kind === "render") return `${r.video} · ${fmt(r.start, false)} → ${r.end != null ? fmt(r.end, false) : "fin"}`;
  if (j.kind === "auto") return `${r.video} · ${r.count} clips`;
  return r.video;
}

function progressBar(j) {
  return j.progress != null
    ? `<div class="progress"><i style="width:${Math.round(j.progress * 100)}%"></i></div>`
    : `<div class="progress-indet"></div>`;
}

async function cancelJob(id) {
  try {
    await api(`/api/jobs/${id}/cancel`, { method: "POST" });
    schedulePoll(200);
  } catch (err) {
    toast(err.message, { type: "error" });
  }
}
$("#jobs-list").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-cancel]");
  if (btn) { btn.disabled = true; cancelJob(btn.dataset.cancel); }
});

function renderJobs() {
  const active = state.jobs.filter((j) => j.status === "queued" || j.status === "running");
  const running = active.find((j) => j.status === "running");

  const pill = $("#activity");
  pill.hidden = !active.length;
  if (active.length) {
    const pct = running?.progress != null ? ` · ${Math.round(running.progress * 100)}%` : "";
    const label = running ? `${KIND_LABEL[running.kind]}: ${running.stage}${pct}` : "En cola";
    $("#activity-label").textContent = active.length > 1 ? `${label} · +${active.length - 1}` : label;
  }

  const recent = state.jobs.slice(0, 12);
  $("#jobs-section").hidden = !recent.length;
  $("#jobs-list").innerHTML = recent.map((j) => {
    const elapsed = j.started_at ? ((j.finished_at || Date.now() / 1000) - j.started_at) : 0;
    const statusText = { queued: "En cola", running: "Procesando", done: "Listo", error: "Error", cancelled: "Cancelado" }[j.status];
    const icon = j.status === "running" ? `<span class="spinner"></span>`
      : j.status === "done" ? `<svg viewBox="0 0 24 24" width="16" height="16"><path d="m5 12 5 5 9-10" fill="none" stroke="var(--in)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`
      : j.status === "error" ? `<svg viewBox="0 0 24 24" width="16" height="16"><path d="M12 7v6m0 4h.01" fill="none" stroke="var(--danger)" stroke-width="2.4" stroke-linecap="round"/></svg>`
      : `<svg viewBox="0 0 24 24" width="16" height="16"><circle cx="12" cy="12" r="7" fill="none" stroke="var(--muted)" stroke-width="2"/><path d="M12 8.5V12l2.5 1.5" fill="none" stroke="var(--muted)" stroke-width="2" stroke-linecap="round"/></svg>`;
    const isActive = j.status === "queued" || j.status === "running";
    const action = j.status === "done" && j.kind === "render" && j.result?.output
      ? `<a class="btn sm" href="/media/output/${encodeURIComponent(j.result.output)}" download>Descargar</a>`
      : `<span class="job-actions">
           ${j.progress != null && j.status === "running" ? `<span class="pct">${Math.round(j.progress * 100)}%</span>` : ""}
           ${isActive ? `<button class="btn sm ghost danger" data-cancel="${j.id}" ${j.cancel_requested ? "disabled" : ""}>Cancelar</button>` : ""}
           <span class="status ${j.status}">${statusText}</span>
         </span>`;
    return `
      <li class="job ${j.status === "error" ? "is-error" : ""}">
        <div class="job-icon">${icon}</div>
        <div>
          <div class="job-title">${KIND_LABEL[j.kind]} — ${escapeHtml(jobTitle(j))}</div>
          <div class="job-sub">
            <span>${escapeHtml(j.stage)}</span>
            ${elapsed ? `<span>· ${fmt(elapsed, false)}</span>` : ""}
            ${j.kind === "render" ? `<span>· ${escapeHtml(j.request.mode)} · ${escapeHtml(j.request.style)}</span>` : ""}
          </div>
          ${j.status === "running" ? progressBar(j) : ""}
          ${j.kind === "auto" && j.result?.outputs?.length ? `<div class="job-sub">${j.result.outputs.length} clip(s) listos</div>` : ""}
          ${j.error ? `<div class="job-error">${escapeHtml(j.error)}</div>` : ""}
        </div>
        ${action}
      </li>`;
  }).join("");
  updateRenderButton();
}

let pollTimer = null;
function schedulePoll(ms) {
  clearTimeout(pollTimer);
  pollTimer = setTimeout(pollJobs, ms);
}

async function pollJobs() {
  try {
    state.jobs = await api("/api/jobs");
  } catch (_) {
    schedulePoll(4000);
    return;
  }
  for (const j of state.jobs) {
    const prev = state.jobStatus[j.id];
    if (prev && prev !== j.status) onJobTransition(j);
    state.jobStatus[j.id] = j.status;
    // Recupera resultados de búsquedas hechas antes de recargar la página
    if ((j.kind === "highlights" || j.kind === "auto") && j.status === "done" && !state.highlights[j.request.video]) {
      state.highlights[j.request.video] = (j.kind === "auto" ? j.result?.highlights : j.result) || [];
      if (state.current?.name === j.request.video) renderHighlights();
    }
  }
  renderJobs();
  if (state.current) {
    const name = state.current.name;
    if (!state.transcript?.segments?.length) {
      // Cuando un piloto automático termina de transcribir, muestra la transcripción sin esperar al final
      const auto = activeJobFor("auto", name);
      if (auto && !auto.stage.startsWith("Transcribiendo audio") && !state.reloadedTranscriptFor.has(auto.id)) {
        state.reloadedTranscriptFor.add(auto.id);
        loadTranscript();
      } else renderTranscript();
    }
    if (activeJobFor("highlights", name) || activeJobFor("auto", name) || $("#btn-find-highlights").disabled) renderHighlights();
    const banner = $("#transcript-body .draft-banner");
    if (banner) banner.outerHTML = draftBanner();
  }
  // Durante el piloto automático, los clips van apareciendo en la galería según se crean
  if (!$("#view-clips").hidden && state.jobs.some((j) => j.kind === "auto" && j.status === "running")) loadOutputs();
  const active = state.jobs.some((j) => j.status === "queued" || j.status === "running");
  schedulePoll(active ? 1200 : 5000);
}

function onJobTransition(j) {
  const isCurrent = state.current?.name === j.request.video;
  if (j.status === "error") {
    toast(`${KIND_LABEL[j.kind]} falló: ${j.error}`, { type: "error", timeout: 8000 });
    return;
  }
  if (j.status === "cancelled") {
    toast(`${KIND_LABEL[j.kind]} cancelado`);
    if (j.kind === "auto") loadOutputs();
    if (isCurrent) { renderTranscript(); renderHighlights(); }
    return;
  }
  if (j.status !== "done") return;
  if (j.kind === "render") {
    state.newOutputs.add(j.result.output);
    loadOutputs();
    toast(`Clip listo: ${j.result.output}`, { type: "success", action: "Ver", onAction: () => showView("clips"), timeout: 7000 });
  } else if (j.kind === "transcribe") {
    toast("Transcripción lista", { type: "success" });
    if (isCurrent) loadTranscript();
  } else if (j.kind === "highlights") {
    state.highlights[j.request.video] = j.result || [];
    if (isCurrent) { loadTranscript(); renderHighlights(); }
    toast(`${(j.result || []).length} momentos encontrados`, { type: "success" });
  } else if (j.kind === "auto") {
    const outs = j.result?.outputs || [];
    outs.forEach((o) => state.newOutputs.add(o));
    state.highlights[j.request.video] = j.result?.highlights || [];
    loadOutputs();
    if (isCurrent) { loadTranscript(); renderHighlights(); }
    toast(outs.length ? `Piloto automático: ${outs.length} clips listos` : "Piloto automático: no se encontraron momentos con voz",
      { type: outs.length ? "success" : "info", action: outs.length ? "Ver" : undefined, onAction: () => showView("clips"), timeout: 8000 });
  }
}

/* ---------------- Galería de clips ---------------- */

async function loadOutputs() {
  try { state.outputs = await api("/api/outputs"); } catch (_) { return; }
  $("#clips-count").textContent = state.outputs.length;
  const g = $("#gallery");
  if (!state.outputs.length) {
    g.innerHTML = `<div class="empty-box gallery-empty"><strong>Todavía no hay clips</strong><p class="muted small">Los clips que crees aparecerán aquí, listos para descargar y subir.</p></div>`;
    return;
  }
  g.innerHTML = state.outputs.map((o) => `
    <article class="clip-card ${state.newOutputs.has(o.name) ? "is-new" : ""}">
      <video src="/media/output/${encodeURIComponent(o.name)}" preload="metadata" controls playsinline></video>
      <div class="clip-info">
        <div class="clip-name">${escapeHtml(o.name)}</div>
        <div class="clip-sub">${o.duration ? fmt(o.duration, false) : "—"} · ${fmtSize(o.size)} · ${new Date(o.mtime * 1000).toLocaleString("es", { dateStyle: "short", timeStyle: "short" })}</div>
        <div class="clip-actions">
          <a class="btn sm primary" href="/media/output/${encodeURIComponent(o.name)}" download>Descargar</a>
          <button class="btn sm danger" data-delete="${escapeHtml(o.name)}">Eliminar</button>
        </div>
      </div>
    </article>`).join("");
}

$("#gallery").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-delete]");
  if (!btn) return;
  // Confirmación en dos pasos, sin diálogos modales
  if (!btn.dataset.armed) {
    btn.dataset.armed = "1";
    btn.textContent = "¿Seguro?";
    setTimeout(() => { if (btn.isConnected) { delete btn.dataset.armed; btn.textContent = "Eliminar"; } }, 3000);
    return;
  }
  try {
    await api(`/api/outputs/${encodeURIComponent(btn.dataset.delete)}`, { method: "DELETE" });
    toast("Clip eliminado");
    loadOutputs();
  } catch (err) {
    toast(err.message, { type: "error" });
  }
});

/* ---------------- Inicio ---------------- */

const AUTOPILOT_KEY = "clips.autopilotOnUpload";
try { $("#autopilot-on-upload").checked = localStorage.getItem(AUTOPILOT_KEY) === "1"; } catch (_) { /* sin almacenamiento */ }
$("#autopilot-on-upload").addEventListener("change", (e) => {
  try { localStorage.setItem(AUTOPILOT_KEY, e.target.checked ? "1" : "0"); } catch (_) { /* sin almacenamiento */ }
  if (e.target.checked) toast("Los próximos videos que subas se convertirán en clips automáticamente");
});

(async function init() {
  loadCorrections();
  try {
    await loadPresets();
    await loadSystemInfo();
    updatePreviewCaption();
    onLayoutChange();
    await Promise.all([loadVideos(), loadOutputs()]);
    if (state.videos.length === 1) selectVideo(state.videos[0]);
  } catch (err) {
    toast(`No se pudo conectar con el servidor: ${err.message}`, { type: "error", timeout: 10000 });
  }
  pollJobs();
  requestAnimationFrame(tick);
})();
