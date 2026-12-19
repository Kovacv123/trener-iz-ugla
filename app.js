// app.mjs — Trener iz ugla: the page. Three views (home, work, report), the video
// processing loop, the stage with the skeleton overlay, the round strip and the report.
// Plain ES module, no framework. Analysis lives in analysis.mjs, texts in copy.mjs.

import { createPoseTracker, gpuHealth, MODELS, WASM_MEGABYTES } from './pose.js';
import { DRILLS, STANCES, STANCE_NAME, RULES, WARNINGS, eventName, plural } from './copy.js';
import { analyze } from './analysis.js';

// ---------------------------------------------------------------- constants

const PREFS_KEY = 'tiu.prefs.v1';
const HISTORY_KEY = 'tiu.history.v1';
const HISTORY_MAX = 20;
const DEFAULT_PREFS = { drill: 'free', stance: 'auto', model: 'full', gpu: false, facing: 'user', sound: true };

const MAX_SECONDS = 180;
// Live camera mode exists only on a standalone secure page (never inside the Claude artifact frame).
const LIVE_OK = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia) && window.isSecureContext && window.self === window.top;
const META_TIMEOUT_MS = 20000;
const STALL_MS = 3000;
const SEEK_STEP = 1 / 20;
const SEEK_TIMEOUT_MS = 2000;
const RATES = [0.33, 0.5, 0.75, 1];   // never slower than a third of real time: a slow phone samples fewer frames instead
const SPEEDS = [0.25, 0.5, 1];
const PAD_S = 0.4;           // seconds shown before/after a selected strike
const NEAREST_MAX_S = 0.2;   // overlay: draw nothing if no tracked frame this close

const MSG = {
  decode: 'Ovaj snimak ne mogu da pustim. Probaj drugi snimak ili ga sačuvaj kao MP4.',
  nobody: 'Na snimku nisam našao osobu. Proveri da si ceo u kadru i da ima dovoljno svetla.',
  analysis: 'Analiza snimka nije uspela. Probaj ponovo ili sa drugim snimkom.',
  tracker: 'Praćenje tela nije moglo da se pokrene na ovom uređaju.',
};

// Round-level rules: no single strike shows them, the rate line uses RULES[rule].measure(value).
const ROUND_RULES = new Set(['idle_guard_lead', 'idle_guard_rear', 'stance_narrow', 'stance_wide', 'knees_locked']);
// Genitive forms after "od N …" for the strikes a per-strike rule is judged on: [1, 2–4, 5+].
const RULE_NOUN = {
  extension: ['direkta', 'direkta', 'direkata'],
  rotation: ['zadnjeg direkta', 'zadnja direkta', 'zadnjih direkata'],
  hook_elbow: ['krošea', 'krošea', 'krošea'],
  hook_angle: ['krošea', 'krošea', 'krošea'],
  chamber: ['front kika', 'front kika', 'front kikova'],
  hip_turn: ['kružnog udarca', 'kružna udarca', 'kružnih udaraca'],
  guard_kick: ['udarca nogom', 'udarca nogom', 'udaraca nogom'],
  kick_extension: ['udarca nogom', 'udarca nogom', 'udaraca nogom'],
  support_knee: ['udarca nogom', 'udarca nogom', 'udaraca nogom'],
  return_kick: ['udarca nogom', 'udarca nogom', 'udaraca nogom'],
  lean: ['udarca nogom', 'udarca nogom', 'udaraca nogom'],
  spin_arms: ['udarca iz okreta', 'udarca iz okreta', 'udaraca iz okreta'],
};
const STRIKE_GEN = ['udarca', 'udarca', 'udaraca'];
const STRIKE_NOM = ['udarac', 'udarca', 'udaraca'];
const FIX_HEADINGS = { 1: 'Jedna stvar za sledeću rundu', 2: 'Dve stvari za sledeću rundu', 3: 'Tri stvari za sledeću rundu' };
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'maj', 'jun', 'jul', 'avg', 'sep', 'okt', 'nov', 'dec'];

// Skeleton: shoulders, arms, torso sides, hips, legs, feet. Face skipped except the nose dot.
const BONES = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24],
  [23, 25], [25, 27], [24, 26], [26, 28], [27, 29], [29, 31], [27, 31], [28, 30], [30, 32], [28, 32]];
const JOINTS = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32];
const VIS_MIN = 0.35;
const OVERLAY = { bone: '#FFFFFF', under: 'rgba(0,0,0,.55)', fault: '#FF2D46' };
// Limb colours in the report player (fixed: they sit on footage)
const LIMB = { green: '#3FCF8E', red: '#FF2D46', blue: '#6E9BFF' };
const ARM_BONES = { L: [[11, 13], [13, 15]], R: [[12, 14], [14, 16]] };
const LEG_BONES = { L: [[23, 25], [25, 27], [27, 29], [29, 31], [27, 31]], R: [[24, 26], [26, 28], [28, 30], [30, 32], [28, 32]] };
const WRIST = { L: 15, R: 16 };
const other = (side) => (side === 'L' ? 'R' : 'L');
const boneKey = (a, b) => (a < b ? `${a}-${b}` : `${b}-${a}`);

// Hard-coded sample for the "Primer izveštaja" block on home (never the user's data).
const SAMPLE = {
  duration: 65,
  events: [
    [3.1, 'arm', true], [4.0, 'arm', false], [9.6, 'leg', true], [14.2, 'arm', true], [15.0, 'arm', false],
    [21.8, 'arm', true], [27.5, 'leg', false], [33.0, 'arm', true], [33.8, 'arm', false], [40.4, 'leg', true],
    [46.1, 'arm', false], [51.7, 'arm', true], [52.5, 'arm', false], [59.2, 'leg', true],
  ].map(([t, limb, clean], i) => ({ id: i + 1, tPeak: t, tStart: t - 0.2, tEnd: t + 0.3, limb, faults: clean ? [] : [{}] })),
};

// ---------------------------------------------------------------- state

let prefs = { ...DEFAULT_PREFS };
const state = { view: 'home', phase: 'idle', selId: null, speed: 0.5, wholeSpeed: 0.5, error: null, zoomed: true };
let session = null;          // finished round: { url, frames, result, duration, aspect, at }
let job = null;              // running analysis: { cancelled, url, ctx }
let tracker = { key: null, promise: null, instance: null };
let started = false;

const $ = (id) => document.getElementById(id);
const el = {};

// ---------------------------------------------------------------- small helpers

function storeGet(key) {
  try { const s = window.localStorage.getItem(key); return s ? JSON.parse(s) : null; } catch { return null; }
}
function storeSet(key, value) {
  try { window.localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage unavailable */ }
}
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const num = (v, d = 0) => (Number.isFinite(v) ? v : d);
const pct = (v) => Math.round(clamp(num(v), 0, 100));
const dec = (v, d = 1) => v.toFixed(d).replace('.', ',');
const pad2 = (n) => String(n).padStart(2, '0');

function fmtClock(s) {
  const total = Math.max(0, Math.floor(num(s) + 1e-6));
  return `${Math.floor(total / 60)}:${pad2(total % 60)}`;
}
function fmtClockD(s) {
  const tenths = Math.max(0, Math.floor(num(s) * 10 + 1e-6));
  const m = Math.floor(tenths / 600); const rest = tenths - m * 600;
  return `${m}:${pad2(Math.floor(rest / 10))},${rest % 10}`;
}
function fmtDate(d, withYear) {
  return `${d.getDate()}. ${MONTHS[d.getMonth()]}${withYear ? ' ' + d.getFullYear() : ''}, ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
const fmtSpeed = (r) => `${String(r).replace('.', ',')}×`;
const drillLabel = (id) => (DRILLS.find((d) => d.id === id) || {}).label || '';
const reduceMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

function sanitizePrefs(p) {
  const out = {};
  if (!p || typeof p !== 'object') return out;
  if (DRILLS.some((d) => d.id === p.drill)) out.drill = p.drill;
  if (STANCES.some((s) => s.id === p.stance)) out.stance = p.stance;
  if (p.model === 'full' || p.model === 'lite') out.model = p.model;
  if (typeof p.gpu === 'boolean') out.gpu = p.gpu;
  if (p.facing === 'user' || p.facing === 'environment') out.facing = p.facing;
  if (typeof p.sound === 'boolean') out.sound = p.sound;
  return out;
}
function savePrefs() { storeSet(PREFS_KEY, prefs); }

// ---------------------------------------------------------------- overlay drawing

/**
 * Draw one pose onto the overlay canvas. lm = 33 × [x, y, z, visibility], x/y normalised.
 * aspect = video width / height; the pose is mapped into the video's box inside the canvas.
 */
function drawPose(ctx, lm, { aspect, highlight, box, colors, mirror } = {}) {
  const c = ctx.canvas; const W = c.width, H = c.height;
  ctx.clearRect(0, 0, W, H);
  if (!lm || !W || !H) return;
  let bw = W, bh = H, ox = 0, oy = 0;
  if (box) {
    // the stage shows only the zoom box: map normalised frame coords into it
    bw = W / box.w; bh = H / box.h; ox = -box.x * bw; oy = -box.y * bh;
  } else if (aspect && Number.isFinite(aspect)) {
    if (W / H > aspect) { bw = H * aspect; ox = (W - bw) / 2; } else { bh = W / aspect; oy = (H - bh) / 2; }
  }
  const s = W / Math.max(1, c.clientWidth || W);            // device pixels per CSS pixel
  const hot = highlight || new Set();
  const ok = (i) => lm[i * 4 + 3] >= VIS_MIN && Number.isFinite(lm[i * 4]) && Number.isFinite(lm[i * 4 + 1]);
  const X = mirror ? (i) => ox + (1 - lm[i * 4]) * bw : (i) => ox + lm[i * 4] * bw;
  const Y = (i) => oy + lm[i * 4 + 1] * bh;
  const bones = BONES.filter(([a, b]) => ok(a) && ok(b));

  // overlay sizes follow the figure: torso = shoulder midpoint to hip midpoint, in CSS px
  const mid = (a, b) => [(X(a) + X(b)) / 2, (Y(a) + Y(b)) / 2];
  const [sx, sy] = mid(11, 12), [hx, hy] = mid(23, 24);
  const torsoPx = Math.hypot(sx - hx, sy - hy) / s;
  const torso = Number.isFinite(torsoPx) && torsoPx > 0 ? torsoPx : 60;
  const boneW = clamp(torso * 0.035, 1.5, 3) * s;
  const underW = boneW + 2 * s;
  const dotR = clamp(torso * 0.03, 1.5, 3.5) * s;
  const ringR = clamp(torso * 0.16, 5, 14) * s;

  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.strokeStyle = OVERLAY.under; ctx.lineWidth = underW;
  ctx.beginPath();
  for (const [a, b] of bones) { ctx.moveTo(X(a), Y(a)); ctx.lineTo(X(b), Y(b)); }
  ctx.stroke();
  // bone colour: fault (selected strike) wins over limb colour, which wins over white
  const boneColor = (a, b) => ((hot.has(a) || hot.has(b)) ? OVERLAY.fault : ((colors && colors.bones.get(boneKey(a, b))) || OVERLAY.bone));
  const groups = new Map();
  for (const [a, b] of bones) {
    const col = boneColor(a, b);
    if (!groups.has(col)) groups.set(col, []);
    groups.get(col).push([a, b]);
  }
  for (const [col, list] of groups) {
    ctx.strokeStyle = col;
    ctx.lineWidth = col === OVERLAY.bone ? boneW : boneW * 1.3;
    ctx.beginPath();
    for (const [a, b] of list) { ctx.moveTo(X(a), Y(a)); ctx.lineTo(X(b), Y(b)); }
    ctx.stroke();
  }
  const dot = (i, r) => { ctx.beginPath(); ctx.arc(X(i), Y(i), r, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); };
  ctx.strokeStyle = OVERLAY.under; ctx.lineWidth = Math.max(1, 0.5 * boneW);
  for (const i of JOINTS) {
    if (!ok(i)) continue;
    const col = colors && colors.dots.get(i);
    ctx.fillStyle = hot.has(i) ? OVERLAY.fault : (col || OVERLAY.bone);
    dot(i, col ? dotR * 1.5 : dotR);
  }
  ctx.fillStyle = OVERLAY.bone;
  if (ok(0)) dot(0, dotR * 1.2);
  if (hot.size) {
    for (const i of hot) {
      if (!ok(i)) continue;
      ctx.beginPath(); ctx.arc(X(i), Y(i), ringR, 0, Math.PI * 2);
      ctx.strokeStyle = OVERLAY.under; ctx.lineWidth = underW; ctx.stroke();
      ctx.strokeStyle = OVERLAY.fault; ctx.lineWidth = boneW; ctx.stroke();
    }
  }
}

function sizeCanvas() {
  const c = el.overlay;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.max(1, Math.round(c.clientWidth * dpr)), h = Math.max(1, Math.round(c.clientHeight * dpr));
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; return true; }
  return false;
}

function setStageAspect(aspect) {
  el.stage.style.setProperty('--ar', String(aspect || 16 / 9));
}

const ZOOM_JOINTS = [0, ...Array.from({ length: 22 }, (_, i) => 11 + i)];   // nose and 11–32

/**
 * Box around the fighter in normalised frame coords, or null when the figure already fills the frame.
 * vw, vh = video pixel size; the box's pixel aspect is kept within 0.56..1.78.
 */
function computeZoomBox(frames, vw, vh) {
  const x0 = [], y0 = [], x1 = [], y1 = [];
  for (const f of frames) {
    let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
    for (const j of ZOOM_JOINTS) {
      const x = f.lm[j * 4], y = f.lm[j * 4 + 1], v = f.lm[j * 4 + 3];
      if (!(v >= 0.3) || !Number.isFinite(x) || !Number.isFinite(y)) continue;
      if (x < a) a = x; if (x > c) c = x; if (y < b) b = y; if (y > d) d = y;
    }
    if (a <= c && b <= d) { x0.push(a); y0.push(b); x1.push(c); y1.push(d); }
  }
  if (x0.length < 5 || !vw || !vh) return null;
  let left = percentile(x0, 0.02), top = percentile(y0, 0.02);
  let right = percentile(x1, 0.98), bottom = percentile(y1, 0.98);
  const px = Math.max(0.04, (right - left) * 0.12), py = Math.max(0.04, (bottom - top) * 0.12);
  left = clamp(left - px, 0, 1); right = clamp(right + px, 0, 1);
  top = clamp(top - py, 0, 1); bottom = clamp(bottom + py, 0, 1);
  let w = right - left, h = bottom - top;
  if (!(w > 0) || !(h > 0)) return null;
  if (w > 0.85 && h > 0.85) return null;
  // limit the pixel aspect: grow the short side, centred, kept inside the frame
  const ar = (w * vw) / (h * vh);
  const target = clamp(ar, 0.56, 1.78);
  if (target !== ar) {
    if (ar < target) {          // too tall: widen
      const nw = Math.min(1, (target * h * vh) / vw);
      const cx = left + w / 2;
      left = clamp(cx - nw / 2, 0, 1 - nw); w = nw;
      if (nw >= 1) { const nh = Math.min(1, (vw / target) / vh); const cy = top + h / 2; top = clamp(cy - nh / 2, 0, 1 - nh); h = nh; }
    } else {                    // too wide: heighten
      const nh = Math.min(1, (w * vw) / (target * vh));
      const cy = top + h / 2;
      top = clamp(cy - nh / 2, 0, 1 - nh); h = nh;
      if (nh >= 1) { const nw = Math.min(1, (target * vh) / vw); const cx = left + w / 2; left = clamp(cx - nw / 2, 0, 1 - nw); w = nw; }
    }
  }
  if (w > 0.85 && h > 0.85) return null;
  return { x: left, y: top, w, h };
}

/** The zoom box in use right now: only in the report, only when zoomed. */
function activeBox() {
  return state.view === 'report' && session && session.zoom && state.zoomed ? session.zoom : null;
}

/** Stage aspect and video crop for the current view and zoom state. */
function applyStageView() {
  const v = el.video;
  const box = activeBox();
  if (box) {
    setStageAspect((box.w * session.vw) / (box.h * session.vh));
    v.style.inset = 'auto';
    v.style.width = `${(100 / box.w).toFixed(4)}%`;
    v.style.height = `${(100 / box.h).toFixed(4)}%`;
    v.style.left = `${(-box.x / box.w * 100).toFixed(4)}%`;
    v.style.top = `${(-box.y / box.h * 100).toFixed(4)}%`;
  } else {
    for (const k of ['inset', 'width', 'height', 'left', 'top']) v.style.removeProperty(k);
    if (session && state.view === 'report') setStageAspect(session.aspect);
  }
  if (el.btnZoom) {
    const has = !!(session && session.zoom) && state.view === 'report';
    el.btnZoom.hidden = !has;
    el.btnZoom.textContent = state.zoomed ? 'Ceo kadar' : 'Približi';
    el.btnZoom.setAttribute('aria-pressed', state.zoomed ? 'true' : 'false');
  }
  requestAnimationFrame(() => { sizeCanvas(); markDirty(); });
}

// ---------------------------------------------------------------- round strip (SVG)

const STRIP_H = 72, STRIP_BASE = 30, STRIP_PAD = 10;

function stripGeo(svg, duration) {
  const W = Math.round(svg.getBoundingClientRect().width);
  const dur = Math.max(0.1, num(duration, 1));
  return { W, dur, x: (t) => STRIP_PAD + (clamp(num(t), 0, dur) / dur) * (W - 2 * STRIP_PAD) };
}

function renderStrip(svg, { duration, events, selId = null, range = null, head = null }) {
  const g = stripGeo(svg, duration);
  if (!g.W) return;
  svg.setAttribute('viewBox', `0 0 ${g.W} ${STRIP_H}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  let h = '';
  if (range) {
    const a = g.x(range[0]), b = g.x(range[1]);
    h += `<rect class="s-range" x="${a.toFixed(1)}" y="2" width="${Math.max(2, b - a).toFixed(1)}" height="56"/>`;
  }
  const step = g.dur > 90 ? 30 : 10;
  for (let t = 0; t <= g.dur + 1e-6; t += step) {
    const x = g.x(t);
    h += `<line class="s-grid" x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="4" y2="56"/>`;
    const anchor = t === 0 ? 'start' : (x > g.W - 22 ? 'end' : 'middle');
    const lx = t === 0 ? Math.max(0, x - 2) : x;
    h += `<text class="s-lbl" x="${lx.toFixed(1)}" y="70" text-anchor="${anchor}">${fmtClock(t)}</text>`;
  }
  h += `<line class="s-base" x1="${STRIP_PAD}" x2="${g.W - STRIP_PAD}" y1="${STRIP_BASE}" y2="${STRIP_BASE}"/>`;
  const sorted = [...events].sort((a, b) => (a.id === selId) - (b.id === selId));
  for (const ev of sorted) {
    const x = g.x(ev.tPeak).toFixed(1);
    const sel = ev.id === selId;
    const leg = ev.limb === 'leg';
    const len = sel ? 28 : 20;
    const y2 = leg ? STRIP_BASE + len : STRIP_BASE - len;
    const cls = sel ? 's-sel' : ((ev.faults && ev.faults.length) ? 's-fault' : 's-clean');
    h += `<line class="${cls}" x1="${x}" x2="${x}" y1="${STRIP_BASE}" y2="${y2}"/>`;
  }
  if (head !== null) h += `<line class="s-head" x1="0" x2="0" y1="0" y2="60"/>`;
  svg.innerHTML = h;
  if (head !== null) updatePlayhead(svg, duration, head);
}

function updatePlayhead(svg, duration, t) {
  const line = svg.querySelector('.s-head');
  if (!line) return;
  const x = stripGeo(svg, duration).x(t).toFixed(1);
  line.setAttribute('x1', x); line.setAttribute('x2', x);
}

// ---------------------------------------------------------------- views

function setView(v) {
  state.view = v;
  el.viewHome.hidden = v !== 'home';
  el.viewWork.hidden = v !== 'work';
  el.viewReport.hidden = v !== 'report';
  el.viewLive.hidden = v !== 'live';
  el.btnTop.hidden = v === 'home' || v === 'live';
  el.btnTop.textContent = v === 'work' ? 'Prekini' : 'Nova runda';
  const slot = v === 'report' ? el.reportSlot : v === 'live' ? el.liveSlot : el.workSlot;
  if (v !== 'live') el.stage.classList.remove('mirror');
  if (el.stageWrap.parentNode !== slot) slot.appendChild(el.stageWrap);
  applyStageView();
  window.scrollTo(0, 0);
  if (v === 'report') startReportLoop(); else stopReportLoop();
  if (v === 'home') renderHome();
  requestAnimationFrame(() => { sizeCanvas(); markDirty(); });
}

function goHome() {
  stopLive();
  el.stageWrap.hidden = false;
  if (job) { job.cancelled = true; job = null; }
  el.video.pause();
  el.caption.hidden = true;
  state.zoomed = true;
  setView('home');
}

// ---------------------------------------------------------------- home

function buildChips(container, items, name, onPick) {
  container.innerHTML = items.map((it) =>
    `<label class="chip"><input type="radio" class="vh" name="${name}" id="${name}-${it.id}" value="${it.id}"><span>${esc(it.label)}</span></label>`).join('');
  container.addEventListener('change', (e) => { if (e.target.name === name) onPick(e.target.value); });
}

function syncControls() {
  for (const d of DRILLS) $(`drill-${d.id}`).checked = d.id === prefs.drill;
  for (const s of STANCES) $(`stance-${s.id}`).checked = s.id === prefs.stance;
  el.drillHint.textContent = (DRILLS.find((d) => d.id === prefs.drill) || {}).hint || '';
  $('model-full').checked = prefs.model === 'full';
  $('model-lite').checked = prefs.model === 'lite';
  const bad = gpuHealth() === 'bad';
  el.optGpu.disabled = bad;
  el.optGpu.checked = !bad && prefs.gpu;
  el.gpuNote.hidden = !bad;
}

function loadHistory() {
  const list = storeGet(HISTORY_KEY);
  return Array.isArray(list) ? list.filter((e) => e && typeof e === 'object') : [];
}

function renderHome() {
  syncControls();
  const rows = [];
  for (const e of loadHistory()) {
    const at = new Date(e.at);
    if (Number.isNaN(at.getTime())) continue;
    const parts = [];
    if (Number.isFinite(e.strikes)) parts.push(`${e.strikes} ${plural(e.strikes, STRIKE_NOM)}`);
    if (Number.isFinite(e.cleanPct) && num(e.strikes) > 0) parts.push(`${pct(e.cleanPct)} % čistih`);
    const fix = e.topFix && RULES[e.topFix] ? RULES[e.topFix].title : '';
    rows.push(`<li class="hist">
      <div class="hist-top"><span class="hist-date">${esc(fmtDate(at, false))}</span><span class="hist-drill">${e.live === true ? 'uživo · ' : ''}${esc(drillLabel(e.drill))}${Number.isFinite(e.duration) ? ' · ' + fmtClock(e.duration) : ''}</span></div>
      ${parts.length ? `<div class="hist-stats">${esc(parts.join(' · '))}</div>` : ''}
      ${fix ? `<div class="hist-fix">${esc(fix)}</div>` : ''}
    </li>`);
  }
  el.historyList.innerHTML = rows.join('');
  el.historyBlock.hidden = rows.length === 0;
  el.exampleBlock.hidden = rows.length > 0;
  if (!rows.length) requestAnimationFrame(renderExampleStrip);
}

function renderExampleStrip() {
  if (el.exampleBlock.hidden || state.view !== 'home') return;
  renderStrip(el.exampleStrip, { duration: SAMPLE.duration, events: SAMPLE.events });
}

// ---------------------------------------------------------------- work view UI

let uiLast = 0;
function workStatus(text, frac, { indeterminate = false } = {}) {
  el.workStatus.textContent = text;
  el.workBarWrap.classList.toggle('indet', indeterminate);
  if (frac !== null && frac !== undefined) el.workBar.style.width = `${(clamp(frac, 0, 1) * 100).toFixed(1)}%`;
}

function resetWorkUI() {
  el.workPanel.hidden = false;
  el.stageWrap.hidden = false;
  el.workError.hidden = true;
  el.counters.hidden = true;
  el.cntFrames.textContent = '0'; el.cntMiss.textContent = '0';
  el.caption.hidden = true;
  const c = el.overlay.getContext('2d'); c.clearRect(0, 0, el.overlay.width, el.overlay.height);
  workStatus('Pripremam snimak…', 0, { indeterminate: true });
}

function showError(message) {
  state.error = message; state.phase = 'error';
  el.video.pause();
  el.workPanel.hidden = true;
  el.stageWrap.hidden = true;
  el.workError.hidden = false;
  el.workErrorMsg.textContent = message;
  el.btnTop.textContent = 'Nova runda';
  el.btnBack.focus({ preventScroll: true });
}

function onTrackerProgress(p) {
  if (live && live.phase === 'loading') { liveProgress(p); return; }
  if (!job || state.phase !== 'loading') return;
  if (p.stage === 'download') {
    if (p.cached) workStatus('Učitavam model…', p.total ? p.loaded / p.total : 0);
    else workStatus(`Preuzimam model za praćenje tela… ${dec(p.loaded / 1e6)} / ${dec(p.total / 1e6)} MB`, p.total ? p.loaded / p.total : 0);
  } else if (p.stage === 'init') {
    workStatus('Pokrećem praćenje…', 1, { indeterminate: true });
  }
}

function updateAnalyseUI(ctx, force) {
  const now = performance.now();
  if (!force && now - uiLast < 250) return;
  uiLast = now;
  const t = Math.max(0, ctx.lastT);
  el.workStatus.textContent = ctx.finiteDur ? `Gledam snimak… ${fmtClock(t)} / ${fmtClock(ctx.limit)}` : `Gledam snimak… ${fmtClock(t)}`;
  el.workBar.style.width = `${(clamp(t / ctx.limit, 0, 1) * 100).toFixed(1)}%`;
  el.cntFrames.textContent = String(ctx.frames.length);
  el.cntMiss.textContent = String(ctx.missed);
}

// ---------------------------------------------------------------- tracker cache

function getTracker(model = prefs.model) {
  const gpu = !!prefs.gpu && gpuHealth() !== 'bad';
  const key = `${model}|${gpu ? 'gpu' : 'cpu'}`;
  if (tracker.key === key && tracker.promise) {
    if (tracker.instance && state.view === 'work') workStatus('Pokrećem praćenje…', 1);
    return tracker.promise;
  }
  const old = tracker;
  if (old.promise) old.promise.then((t) => t.close(), () => {});
  const promise = createPoseTracker({ model, gpu, onProgress: onTrackerProgress });
  tracker = { key, promise, instance: null };
  promise.then(
    (t) => { if (tracker.promise === promise) tracker.instance = t; else t.close(); },
    () => { if (tracker.promise === promise) tracker = { key: null, promise: null, instance: null }; },
  );
  return promise;
}

// ---------------------------------------------------------------- processing a video

function waitForMetadata(video, ms) {
  return new Promise((resolve, reject) => {
    if (video.readyState >= 1) { resolve(); return; }
    let timer = 0;
    const done = (ok) => {
      clearTimeout(timer);
      video.removeEventListener('loadedmetadata', onMeta);
      video.removeEventListener('error', onErr);
      ok ? resolve() : reject(new Error('decode'));
    };
    const onMeta = () => done(true);
    const onErr = () => done(false);
    video.addEventListener('loadedmetadata', onMeta);
    video.addEventListener('error', onErr);
    timer = setTimeout(() => done(false), ms);
  });
}

function processFrame(ctx, t) {
  const a = performance.now();
  let pose = null;
  try { pose = ctx.tracker.detect(el.video, t * 1000); } catch (e) { console.warn('detect', e); }
  ctx.detectTimes.push((performance.now() - a) / 1000);
  if (ctx.detectTimes.length > 20) ctx.detectTimes.shift();
  if (pose) ctx.frames.push({ t, lm: pose.lm, w: pose.w }); else ctx.missed++;
  ctx.lastT = t;
  drawPose(el.overlay.getContext('2d'), pose ? pose.lm : null, { aspect: ctx.aspect });
  updateAnalyseUI(ctx, false);
}

function percentile(values, q) {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.floor(q * (s.length - 1))))];
}

/** Play the video slowly and track every frame as it is shown. Resolves 'done' | 'stall' | 'cancel'. */
function playThrough(ctx) {
  const video = el.video;
  return new Promise((resolve) => {
    let finished = false;
    let lastCb = performance.now();
    let lastAdapt = lastCb;
    let prevMedia = -1;
    const gaps = [];
    const finish = (how) => {
      if (finished) return;
      finished = true;
      clearInterval(guard);
      video.removeEventListener('ended', onEnded);
      video.pause();
      resolve(how);
    };
    const onEnded = () => finish('done');
    const adapt = () => {
      const frameInterval = gaps.length >= 10 ? percentile(gaps, 0.1) : 1 / 30;
      const avg = ctx.detectTimes.reduce((s, v) => s + v, 0) / Math.max(1, ctx.detectTimes.length);
      if (!(avg > 0)) return;
      const want = clamp(frameInterval / (avg * 1.6), RATES[0], 1);   // 1.6: drawing and scheduling cost time too
      let rate = RATES[0];
      for (const r of RATES) if (r <= want + 1e-9) rate = r;
      if (Math.abs(video.playbackRate - rate) > 1e-6) video.playbackRate = rate;
    };
    const onFrame = (now, md) => {
      if (finished) return;
      if (ctx.job.cancelled) { finish('cancel'); return; }
      lastCb = performance.now();
      const t = md && Number.isFinite(md.mediaTime) ? md.mediaTime : video.currentTime;
      if (prevMedia >= 0 && t > prevMedia) { gaps.push(t - prevMedia); if (gaps.length > 300) gaps.shift(); }
      prevMedia = Math.max(prevMedia, t);
      if (t > ctx.lastT) processFrame(ctx, t);
      if (t >= ctx.limit) { finish('done'); return; }
      if (lastCb - lastAdapt > 1000) { adapt(); lastAdapt = lastCb; }
      video.requestVideoFrameCallback(onFrame);
    };
    const guard = setInterval(() => {
      if (finished) return;
      if (ctx.job.cancelled) { finish('cancel'); return; }
      if (!video.ended && performance.now() - lastCb > STALL_MS) finish('stall');
    }, 250);
    video.addEventListener('ended', onEnded);
    video.muted = true;
    video.playbackRate = 0.5;
    video.requestVideoFrameCallback(onFrame);
    let p;
    try { p = video.play(); } catch { finish('stall'); return; }
    if (p && p.catch) p.catch(() => finish('stall'));
  });
}

function seekTo(t) {
  const video = el.video;
  return new Promise((resolve) => {
    let timer = 0;
    const done = () => { clearTimeout(timer); video.removeEventListener('seeked', done); resolve(); };
    video.addEventListener('seeked', done);
    timer = setTimeout(done, SEEK_TIMEOUT_MS);
    try { video.currentTime = t; } catch { done(); }
  });
}

/** Fallback: step through the video by seeking, 20 frames per second of video. */
async function seekMode(ctx) {
  const video = el.video;
  video.pause();
  let t = ctx.lastT >= 0 ? ctx.lastT + SEEK_STEP : 0;
  while (t <= ctx.limit + 1e-6) {
    if (ctx.job.cancelled) return;
    await seekTo(t);
    if (ctx.job.cancelled) return;
    if (!ctx.finiteDur && video.currentTime + 0.25 < t) break;   // past the end of a clip without a known length
    processFrame(ctx, t);
    if (video.ended) break;
    t += SEEK_STEP;
  }
}

/**
 * Analyse a video file. opts.live: the file is a live round's recording ("Preciznija analiza snimka");
 * opts.historyId: replace that history entry instead of adding one.
 */
async function onFile(file, opts = {}) {
  if (!file) return;
  if (job) job.cancelled = true;
  stopLive();
  const video = el.video;
  video.pause();
  video.srcObject = null;
  if (session && session.url) URL.revokeObjectURL(session.url);
  session = null;
  state.selId = null; state.error = null; state.phase = 'loading';
  const me = { cancelled: false, url: '', ctx: null };
  job = me;

  setView('work');
  resetWorkUI();
  const url = URL.createObjectURL(file);
  me.url = url;
  video.src = url;
  try { video.load(); } catch { /* ignore */ }   // some mobile browsers fetch nothing until asked
  try { await waitForMetadata(video, META_TIMEOUT_MS); } catch {
    if (me.cancelled) return;
    URL.revokeObjectURL(url);
    showError(MSG.decode); return;
  }
  if (me.cancelled) return;
  if (!video.videoWidth || !video.videoHeight) { URL.revokeObjectURL(url); showError(MSG.decode); return; }
  const aspect = video.videoWidth / video.videoHeight;
  setStageAspect(aspect);
  requestAnimationFrame(sizeCanvas);
  if (!Number.isFinite(video.duration)) await settleDuration(video);
  if (me.cancelled) return;
  const dur = video.duration;
  const finiteDur = Number.isFinite(dur) && dur > 0;
  const limit = finiteDur ? Math.min(dur, MAX_SECONDS) : MAX_SECONDS;

  let tr;
  workStatus('Preuzimam model za praćenje tela…', 0);
  try { tr = await getTracker(); } catch (e) {
    if (me.cancelled) return;
    showError((e && e.message) || MSG.tracker); return;
  }
  if (me.cancelled) return;
  tr.newSequence();
  sizeCanvas();

  const ctx = { job: me, tracker: tr, frames: [], missed: 0, lastT: -1, limit, finiteDur, aspect, detectTimes: [] };
  me.ctx = ctx;
  state.phase = 'analysing';
  el.workBarWrap.classList.remove('indet');
  el.counters.hidden = false;
  updateAnalyseUI(ctx, true);

  let how = 'stall';
  if (typeof video.requestVideoFrameCallback === 'function') how = await playThrough(ctx);
  if (me.cancelled) return;
  if (how !== 'done') await seekMode(ctx);
  if (me.cancelled) return;
  video.pause();
  updateAnalyseUI(ctx, true);

  if (ctx.frames.length < 10) { URL.revokeObjectURL(url); showError(MSG.nobody); return; }
  state.phase = 'analysing';
  workStatus('Pravim izveštaj…', 1);
  await new Promise((r) => setTimeout(r, 30));
  let result;
  try { result = analyze(ctx.frames, { drill: prefs.drill, stance: prefs.stance, aspect }); } catch (e) {
    console.error('analyze', e);
    if (me.cancelled) return;
    showError(MSG.analysis); return;
  }
  if (me.cancelled || !result) { if (!result) showError(MSG.analysis); return; }

  const at = opts.at instanceof Date ? opts.at : new Date();
  const duration = finiteDur ? limit : Math.max(ctx.lastT, num(result.meta && result.meta.duration));
  const vw = video.videoWidth, vh = video.videoHeight;
  session = { url, frames: ctx.frames, result, duration, aspect, at, vw, vh, zoom: computeZoomBox(ctx.frames, vw, vh),
    live: !!opts.live, blob: opts.live ? file : null, precise: !!opts.live };
  state.zoomed = true;
  job = null;
  session.historyId = saveHistory(result, duration, at, { id: opts.historyId, live: !!opts.live });

  state.phase = 'done';
  state.selId = null; state.speed = 0.5; state.wholeSpeed = 0.5;
  video.playbackRate = 0.5;
  try { video.currentTime = 0; } catch { /* ignore */ }
  setView('report');
  renderReport();
}

function saveHistory(r, duration, at, { id = null, live: isLive = false } = {}) {
  const s = r.summary || {};
  const g = r.guard || {};
  const guardUp = num(g.activeSeconds) > 0
    ? 100 - Math.max(num(g.lead && g.lead.downPct), num(g.rear && g.rear.downPct)) : null;
  const entry = {
    id: id || at.getTime().toString(36),
    live: isLive,
    at: at.toISOString(),
    drill: (r.meta && r.meta.drill) || prefs.drill,
    duration: Math.round(duration * 10) / 10,
    strikes: num(s.strikes),
    cleanPct: Math.round(num(s.cleanPct)),
    guardUpPct: guardUp === null ? null : Math.round(guardUp),
    topFix: (r.fixes && r.fixes[0] && r.fixes[0].rule) || null,
  };
  const list = loadHistory();
  const k = id ? list.findIndex((e) => e.id === id) : -1;
  if (k >= 0) list[k] = { ...entry, at: list[k].at || entry.at }; else list.unshift(entry);
  storeSet(HISTORY_KEY, list.slice(0, HISTORY_MAX));
  return entry.id;
}

// ---------------------------------------------------------------- report

const events = () => (session && Array.isArray(session.result.events) ? session.result.events : []);
const eventById = (id) => events().find((e) => e.id === id) || null;
const faultsOf = (ev) => (ev && Array.isArray(ev.faults) ? ev.faults.filter((f) => f && RULES[f.rule]) : []);

function rateText(fix) {
  const rule = RULES[fix.rule];
  const ids = Array.isArray(fix.eventIds) ? fix.eventIds : [];
  if (ROUND_RULES.has(fix.rule) || !ids.length) {
    if (Number.isFinite(fix.value)) { const m = rule.measure(fix.value, fix.target); if (m) return m; }
    if (Number.isFinite(fix.rate)) return `${pct(fix.rate * 100)} % vremena`;
  }
  const n = num(fix.applicable);
  return `u ${num(fix.violations)} od ${n} ${plural(n, RULE_NOUN[fix.rule] || STRIKE_GEN)}`;
}

function renderReport() {
  const r = session.result;
  const meta = r.meta || {};
  const sum = r.summary || {};
  const guard = r.guard || {};
  const stance = r.stance || {};

  const stanceText = STANCE_NAME[meta.stance] ? `stav: ${STANCE_NAME[meta.stance]}${meta.stanceSource === 'default' ? ' (pretpostavka)' : ''}` : '';
  el.rMeta.textContent = [fmtDate(session.at, true), fmtClock(session.duration), session.live ? 'uživo' : '',
    drillLabel(meta.drill || prefs.drill), stanceText].filter(Boolean).join(' · ');
  el.btnPrecise.hidden = !(session.live && session.blob && !session.precise);
  const noVideo = !!session.noVideo;
  for (const n of [el.rundaAnchor, el.runda, el.legendStrip, el.legendSkeleton]) n.hidden = noVideo;

  // figures
  const strikes = num(sum.strikes);
  el.fStrikes.textContent = String(strikes);
  el.fClean.textContent = strikes > 0 ? String(pct(sum.cleanPct)) : '–';
  el.fCleanU.hidden = strikes === 0;
  const active = num(guard.activeSeconds) > 0;
  const leadDown = num(guard.lead && guard.lead.downPct), rearDown = num(guard.rear && guard.rear.downPct);
  el.fGuard.textContent = active ? String(pct(100 - Math.max(leadDown, rearDown))) : '–';
  el.fGuardU.hidden = !active;

  // warnings
  const warns = (Array.isArray(meta.warnings) ? meta.warnings : []).filter((k) => WARNINGS[k]);
  el.rWarnings.innerHTML = warns.map((k) => `<p class="warning">${esc(WARNINGS[k])}</p>`).join('');
  el.rWarnings.hidden = warns.length === 0;

  // fixes
  const fixes = (Array.isArray(r.fixes) ? r.fixes : []).filter((f) => f && RULES[f.rule]).slice(0, 3);
  el.rFixesBlock.hidden = fixes.length === 0;
  el.rClean.hidden = !(fixes.length === 0 && strikes > 0);
  el.rFixesTitle.textContent = FIX_HEADINGS[fixes.length] || FIX_HEADINGS[3];
  el.rFixes.innerHTML = fixes.map((f, i) => {
    const rule = RULES[f.rule];
    const frac = Number.isFinite(f.rate) ? f.rate : (num(f.applicable) > 0 ? num(f.violations) / f.applicable : 0);
    const ids = Array.isArray(f.eventIds) ? f.eventIds.filter((id) => eventById(id)) : [];
    return `<li class="fix">
      <div class="fix-num" aria-hidden="true">${i + 1}</div>
      <div>
        <h3>${esc(rule.title)}</h3>
        <div class="rate"><span class="rate-text">${esc(rateText(f))}</span><span class="minibar" aria-hidden="true"><span data-w="${(clamp(frac, 0, 1) * 100).toFixed(1)}"></span></span></div>
        <dl class="fix-dl">
          <div><dt>Ispravka</dt><dd>${esc(rule.cue)}</dd></div>
          <div><dt>Zašto</dt><dd>${esc(rule.why)}</dd></div>
          <div><dt>Vežba</dt><dd>${esc(rule.drill)}</dd></div>
        </dl>
        ${ids.length ? `<button type="button" class="btn btn-secondary btn-sm" id="fix-example-${i + 1}" data-ev="${ids[0]}">Pogledaj primer</button>` : ''}
      </div>
    </li>`;
  }).join('');

  // strikes list
  const evs = events();
  el.rEvents.innerHTML = evs.length ? evs.map((ev) => {
    const faults = faultsOf(ev);
    const tags = faults.length
      ? faults.map((f) => `<span class="fchip">${esc(RULES[f.rule].chip)}</span>`).join('')
      : '<span class="clean">čisto</span>';
    const detail = faults.map((f) => {
      const rule = RULES[f.rule];
      const m = rule.measure(f.value, f.target);
      return `<div class="ev-fault"><b>${esc(rule.title)}</b>${m && !/NaN|undefined/.test(m) ? `<span class="m">${esc(m)}</span>` : ''}<p class="c">${esc(rule.cue)}</p></div>`;
    }).join('');
    return `<li data-ev="${ev.id}">
      <button type="button" class="ev" id="ev-${ev.id}" data-ev="${ev.id}" aria-expanded="false"${faults.length ? ` aria-controls="evd-${ev.id}"` : ''}>
        <span class="ev-time">${fmtClockD(ev.tStart)}</span>
        <span class="ev-main"><span class="ev-name">${esc(eventName(ev))}</span><span class="ev-tags">${tags}</span></span>
      </button>
      ${faults.length ? `<div class="ev-detail" id="evd-${ev.id}" hidden>${detail}</div>` : ''}
    </li>`;
  }).join('') : '<li class="empty muted">Nisam prepoznao nijedan udarac.</li>';

  // guard and stance
  const rows = [];
  if (active) {
    rows.push(['Prednja ruka gore', 100 - leadDown], ['Zadnja ruka gore', 100 - rearDown]);
  }
  if (num(stance.samples) > 0) {
    rows.push(['Stav u dobroj širini', 100 - num(stance.narrowPct) - num(stance.widePct)], ['Kolena opuštena', 100 - num(stance.kneesLockedPct)]);
  }
  el.rGs.innerHTML = rows.map(([label, v]) => {
    const p = pct(v);
    const lv = p >= 85 ? 'good' : p >= 70 ? 'warn' : 'crit';
    return `<li class="gs-row"><span>${esc(label)}</span><span class="gs-bar" aria-hidden="true"><span class="lv-${lv}" data-w="${p}"></span></span><span class="gs-val">${p} %</span></li>`;
  }).join('');
  el.rGsBlock.hidden = rows.length === 0;
  applyWidths(el.viewReport);

  applyStageView();
  el.readout.hidden = !seriesOf();
  el.legendSkeleton.hidden = !seriesOf() || noVideo;
  if (noVideo) for (const b of el.rFixes.querySelectorAll('button[data-ev]')) b.hidden = true;
  updateSpeedUI();
  updateSelectionUI();
  requestAnimationFrame(() => { sizeCanvas(); renderReportStrip(); markDirty(); });
}

/** Bar widths go through CSSOM (not style attributes), so a strict style policy cannot drop them. */
function applyWidths(root) {
  for (const n of root.querySelectorAll('[data-w]')) n.style.width = `${n.dataset.w}%`;
}

function renderReportStrip() {
  if (!session || state.view !== 'report') return;
  const ev = eventById(state.selId);
  renderStrip(el.strip, {
    duration: session.duration,
    events: events(),
    selId: state.selId,
    range: ev ? [ev.tStart - PAD_S, ev.tEnd + PAD_S] : null,
    head: el.video.currentTime,
  });
}

function updateSelectionUI() {
  const ev = eventById(state.selId);
  for (const li of el.rEvents.querySelectorAll('li[data-ev]')) {
    const on = ev && Number(li.dataset.ev) === ev.id;
    li.classList.toggle('sel', !!on);
    const b = li.querySelector('.ev');
    if (b) { b.setAttribute('aria-expanded', on ? 'true' : 'false'); if (on) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current'); }
    const d = li.querySelector('.ev-detail');
    if (d) d.hidden = !on;
  }
  el.btnWhole.hidden = !ev;
  if (ev) {
    const f = faultsOf(ev)[0];
    el.capName.textContent = eventName(ev);
    el.capChip.textContent = f ? RULES[f.rule].chip : 'čisto';
    el.capChip.classList.toggle('ok', !f);
    el.caption.hidden = false;
  } else {
    el.caption.hidden = true;
  }
  renderReportStrip();
  markDirty();
}

function updateSpeedUI() {
  el.btnSpeed.textContent = fmtSpeed(state.speed);
  el.btnSpeed.setAttribute('aria-label', `Brzina ${fmtSpeed(state.speed)}`);
}

const ICON_PLAY = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.5v11l9.5-5.5z"/></svg>';
const ICON_PAUSE = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 2.5h3.2v11H3.5zM9.3 2.5h3.2v11H9.3z"/></svg>';
function updatePlayUI() {
  const paused = el.video.paused;
  el.btnPlay.innerHTML = paused ? ICON_PLAY : ICON_PAUSE;
  el.btnPlay.setAttribute('aria-label', paused ? 'Pusti' : 'Pauziraj');
}

function playVideo() {
  const p = el.video.play();
  if (p && p.catch) p.catch(() => updatePlayUI());
}

function selectEvent(id, { scroll = false } = {}) {
  const ev = eventById(id);
  if (!ev || state.view !== 'report') return;
  if (state.selId === null) state.wholeSpeed = state.speed;
  state.selId = ev.id;
  state.speed = 0.25;
  el.video.playbackRate = 0.25;
  try { el.video.currentTime = Math.max(0, ev.tStart - PAD_S); } catch { /* ignore */ }
  playVideo();
  updateSpeedUI();
  updateSelectionUI();
  if (scroll) scrollToRound();
}

function clearSelection({ play = true } = {}) {
  if (state.selId === null) return;
  state.selId = null;
  state.speed = state.wholeSpeed;
  el.video.playbackRate = state.speed;
  updateSpeedUI();
  updateSelectionUI();
  if (play) playVideo();
}

function roundIsSticky() { return getComputedStyle(el.runda).position === 'sticky'; }

function scrollToRound() {
  el.rundaAnchor.scrollIntoView({ block: 'start', behavior: reduceMotion() ? 'auto' : 'smooth' });
}

// draw loop for the report: overlay follows the video, loops a selected strike
let raf = 0;
let dirty = true;
let lastDrawnT = -1;
function markDirty() { dirty = true; }

function nearestFrame(frames, t) {
  const i = nearestIndex(frames, t);
  return i < 0 ? null : frames[i];
}

/** Index of the tracked frame nearest to t, or −1 when none is within NEAREST_MAX_S. */
function nearestIndex(frames, t) {
  let lo = 0, hi = frames.length - 1;
  if (hi < 0) return -1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].t < t) lo = mid + 1; else hi = mid;
  }
  let best = lo;
  if (lo > 0 && Math.abs(frames[lo - 1].t - t) < Math.abs(frames[best].t - t)) best = lo - 1;
  return Math.abs(frames[best].t - t) <= NEAREST_MAX_S ? best : -1;
}

// ---------------------------------------------------------------- live limb colours and readout

/** The per-frame series from the analysis, or null when absent or not aligned with the frames. */
function seriesOf() {
  if (!session) return null;
  const sr = session.result && session.result.series;
  const n = session.frames.length;
  if (!sr || !sr.gh || !sr.gh.L || !sr.gh.R || sr.gh.L.length !== n || sr.gh.R.length !== n) return null;
  return sr;
}
function linesOf(res = session && session.result) {
  const l = (res && res.meta && res.meta.lines) || {};
  return { guardDown: Number.isFinite(l.guardDown) ? l.guardDown : -0.45, armsOut: Number.isFinite(l.armsOut) ? l.armsOut : 0.8 };
}
const at = (arr, i) => (arr && i >= 0 && i < arr.length ? Number(arr[i]) : NaN);
/** Median of the finite values among frames i−1, i, i+1. */
function med3(arr, i) {
  const v = [at(arr, i - 1), at(arr, i), at(arr, i + 1)].filter(Number.isFinite).sort((a, b) => a - b);
  if (!v.length) return NaN;
  return v.length === 2 ? (v[0] + v[1]) / 2 : v[(v.length - 1) >> 1];
}

/** The strike being shown at time t: the selected one when t is inside it, else any strike containing t. */
function strikeAt(t) {
  const sel = eventById(state.selId);
  if (sel) return (t >= sel.tStart && t <= sel.tEnd) ? sel : null;
  return events().find((ev) => t >= ev.tStart && t <= ev.tEnd) || null;
}

/** 'g' | 'r' | null for one arm's guard on frame i. */
function guardState(sr, side, i, lines = linesOf()) {
  const v = at(sr.gh[side], i);
  if (!Number.isFinite(v)) return null;
  return v >= lines.guardDown ? 'g' : 'r';
}
const STATE_COLOR = { g: LIMB.green, r: LIMB.red, b: LIMB.blue };

/** Arm/leg states for frame i at time t: { L: 'g'|'r'|'b'|null, R: …, legL, legR }. */
function limbStates(sr, i, t, ev, lines = linesOf()) {
  const st = { armL: null, armR: null, legL: null, legR: null };
  if (!ev) { st.armL = guardState(sr, 'L', i, lines); st.armR = guardState(sr, 'R', i, lines); return st; }
  const side = ev.side === 'R' ? 'R' : 'L';
  if (ev.limb === 'leg') st[`leg${side}`] = 'b'; else st[`arm${side}`] = 'b';
  if (ev.kind === 'spin_kick') {
    const out = lines.armsOut;
    const flung = at(sr.reach && sr.reach.L, i) > out && at(sr.reach && sr.reach.R, i) > out;
    for (const s of ['L', 'R']) if (st[`arm${s}`] !== 'b') st[`arm${s}`] = flung ? 'r' : null;
  } else {
    for (const s of ['L', 'R']) if (st[`arm${s}`] !== 'b') st[`arm${s}`] = guardState(sr, s, i, lines);
  }
  return st;
}

function colorsFor(st) {
  const bones = new Map(), dots = new Map();
  for (const s of ['L', 'R']) {
    const a = st[`arm${s}`];
    if (a) { for (const [x, y] of ARM_BONES[s]) bones.set(boneKey(x, y), STATE_COLOR[a]); dots.set(WRIST[s], STATE_COLOR[a]); }
    const l = st[`leg${s}`];
    if (l) for (const [x, y] of LEG_BONES[s]) bones.set(boneKey(x, y), STATE_COLOR[l]);
  }
  return { bones, dots };
}

const MINUS = '\u2212';
function fmtCm(gh, fu) {
  const v = Math.round(gh * fu * 100);
  if (!Number.isFinite(v)) return '–';
  return `${v > 0 ? '+' : v < 0 ? MINUS : ''}${Math.abs(v)} cm`;
}
const fmtDeg = (v) => (Number.isFinite(v) ? `${Math.round(v)}°` : '–');

function setSlot(n, label, value, dotState) {
  el[`ro${n}l`].textContent = label;
  el[`ro${n}v`].textContent = value;
  const d = el[`ro${n}dot`];
  if (dotState === undefined) { d.hidden = true; return; }
  d.hidden = false;
  d.className = `ro-dot${dotState ? ' ' + dotState : ''}`;
}

function updateReadout(sr, i, ev, st) {
  if (!sr) { el.readout.hidden = true; return; }
  el.readout.hidden = false;
  const fu = Number(sr.FU);
  const lean = fmtDeg(med3(sr.lean, i));
  if (i < 0) {
    setSlot(1, ev ? (ev.limb === 'leg' ? 'Koleno' : 'Lakat') : 'Prednja', '–', ev ? undefined : null);
    setSlot(2, ev && ev.kind === 'spin_kick' ? 'Okret' : (ev ? 'Druga ruka' : 'Zadnja'), '–', ev && ev.kind === 'spin_kick' ? undefined : null);
    setSlot(3, 'Nagib', '–');
    return;
  }
  if (!ev) {
    const lead = (session.result.meta && session.result.meta.leadSide) === 'R' ? 'R' : 'L';
    const rear = other(lead);
    setSlot(1, 'Prednja', fmtCm(med3(sr.gh[lead], i), fu), st[`arm${lead}`]);
    setSlot(2, 'Zadnja', fmtCm(med3(sr.gh[rear], i), fu), st[`arm${rear}`]);
  } else {
    const side = ev.side === 'R' ? 'R' : 'L';
    if (ev.limb === 'leg') setSlot(1, 'Koleno', fmtDeg(med3(sr.knee && sr.knee[side], i)));
    else setSlot(1, 'Lakat', fmtDeg(med3(sr.elbow && sr.elbow[side], i)));
    if (ev.kind === 'spin_kick') {
      const i0 = nearestIndex(session.frames, ev.tStart);
      const y0 = med3(sr.shYaw, i0), y = med3(sr.shYaw, i);
      setSlot(2, 'Okret', fmtDeg(Number.isFinite(y0) && Number.isFinite(y) ? Math.min(360, Math.abs(y - y0)) : NaN));
    } else {
      const o = other(side);
      setSlot(2, 'Druga ruka', fmtCm(med3(sr.gh[o], i), fu), st[`arm${o}`]);
    }
  }
  setSlot(3, 'Nagib', lean);
}

function highlightAt(t) {
  const set = new Set();
  const sel = eventById(state.selId);
  const add = (ev) => { for (const f of faultsOf(ev)) for (const j of (Array.isArray(f.joints) ? f.joints : [])) set.add(j); };
  if (sel) { if (t >= sel.tStart && t <= sel.tEnd) add(sel); return set; }
  for (const ev of events()) if (t >= ev.tStart && t <= ev.tEnd) add(ev);
  return set;
}

function reportTick() {
  raf = requestAnimationFrame(reportTick);
  if (!session) return;
  const video = el.video;
  const sel = eventById(state.selId);
  let t = video.currentTime;
  if (sel && !video.paused && t >= sel.tEnd + PAD_S) {
    try { video.currentTime = Math.max(0, sel.tStart - PAD_S); } catch { /* ignore */ }
    t = video.currentTime;
  }
  if (!dirty && t === lastDrawnT) return;
  dirty = false; lastDrawnT = t;
  const i = nearestIndex(session.frames, t);
  const f = i >= 0 ? session.frames[i] : null;
  const sr = seriesOf();
  const ev = sr ? strikeAt(t) : null;
  const st = sr && i >= 0 ? limbStates(sr, i, t, ev) : null;
  drawPose(el.overlay.getContext('2d'), f ? f.lm : null,
    { aspect: session.aspect, box: activeBox(), highlight: f ? highlightAt(t) : null, colors: st ? colorsFor(st) : null });
  updateReadout(sr, i, ev, st || {});
  updatePlayhead(el.strip, session.duration, t);
  el.pTime.textContent = fmtClockD(t);
}
function startReportLoop() { if (!raf) { dirty = true; raf = requestAnimationFrame(reportTick); } }
function stopReportLoop() { if (raf) cancelAnimationFrame(raf); raf = 0; }

function onStripTap(e) {
  if (!session) return;
  const rect = el.strip.getBoundingClientRect();
  const px = e.clientX - rect.left;
  const g = stripGeo(el.strip, session.duration);
  let best = null, bestD = Infinity;
  for (const ev of events()) {
    const d = Math.abs(g.x(ev.tPeak) - px);
    if (d < bestD) { bestD = d; best = ev; }
  }
  if (best && bestD <= 14) { selectEvent(best.id); return; }
  const t = clamp(((px - STRIP_PAD) / Math.max(1, g.W - 2 * STRIP_PAD)) * g.dur, 0, g.dur);
  clearSelection({ play: false });
  try { el.video.currentTime = t; } catch { /* ignore */ }
  markDirty();
}

function onStripKey(e) {
  if (!session) return;
  const evs = events();
  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
  e.preventDefault();
  if (!evs.length) return;
  const t = el.video.currentTime;
  const cur = eventById(state.selId);
  let next;
  if (e.key === 'ArrowRight') next = cur ? evs[Math.min(evs.length - 1, evs.indexOf(cur) + 1)] : evs.find((ev) => ev.tPeak > t) || evs[evs.length - 1];
  else next = cur ? evs[Math.max(0, evs.indexOf(cur) - 1)] : [...evs].reverse().find((ev) => ev.tPeak < t) || evs[0];
  selectEvent(next.id);
}

// ---------------------------------------------------------------- live mode (standalone page only)

const LIVE_WINDOW_S = 10;        // sliding analysis window
const ANNOUNCE_AFTER_S = 0.15;   // a strike is announced once its tEnd is this far in the past
const MATCH_PEAK_S = 0.3;        // same strike between runs: same limb + side, peaks this close
const CUE_GAP_S = 2.5;           // at most one spoken/beeped cue this often
const GUARD_LOW_S = 2;           // a hand low this long outside strikes → "Ruke gore"
const GUARD_REPEAT_S = 4;
const REC_TYPES = ['video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
const LIVE_MSG = {
  denied: 'Dozvoli pristup kameri u pregledaču, pa probaj ponovo.',
  notFound: 'Kamera nije pronađena.',
  other: 'Kamera nije mogla da se pokrene.',
};

let live = null;
const cueLog = [];   // every cue, for checks: { t, kind, text, how }

function liveProgress(p) {
  if (p.stage === 'download') {
    const frac = p.total ? p.loaded / p.total : 0;
    el.liveStatus.textContent = p.cached ? 'Učitavam model…' : `Preuzimam model za praćenje tela… ${dec(p.loaded / 1e6)} / ${dec(p.total / 1e6)} MB`;
    el.liveBarWrap.classList.remove('indet');
    el.liveBar.style.width = `${(clamp(frac, 0, 1) * 100).toFixed(1)}%`;
  } else {
    el.liveStatus.textContent = 'Pokrećem praćenje…';
    el.liveBarWrap.classList.add('indet');
  }
}

function setLivePhase(phase) {
  live.phase = phase;
  el.liveLoading.hidden = phase !== 'loading';
  el.liveHint.hidden = phase !== 'preview';
  el.livePre.hidden = phase !== 'preview';
  el.liveRun.hidden = !(phase === 'countdown' || phase === 'round');
  const inRound = phase === 'round';
  el.lvClock.hidden = !inRound;
  el.lvCountBox.hidden = !inRound;
  el.lvBand.hidden = !inRound;
  el.liveLast.hidden = !inRound;
  el.lvFps.hidden = phase === 'loading';
  el.lvCountdown.hidden = phase !== 'countdown';
}

function updateSoundUI() {
  el.btnLiveSound.setAttribute('aria-pressed', prefs.sound ? 'true' : 'false');
  el.btnLiveSound.setAttribute('aria-label', prefs.sound ? 'Zvuk uključen' : 'Zvuk isključen');
}

async function openCamera(facing) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
  });
  return stream;
}

function cameraMessage(e) {
  const n = e && e.name;
  if (n === 'NotAllowedError' || n === 'SecurityError') return LIVE_MSG.denied;
  if (n === 'NotFoundError' || n === 'OverconstrainedError' || n === 'DevicesNotFoundError') return LIVE_MSG.notFound;
  return LIVE_MSG.other;
}

function liveFail(message) {
  stopLive();
  setView('work');
  showError(message);
}

async function startLive() {
  if (!LIVE_OK) return;
  if (job) { job.cancelled = true; job = null; }
  stopLive();
  el.video.pause();
  el.video.removeAttribute('src');
  live = {
    phase: 'loading', cancelled: false, stream: null, tracker: null, facing: prefs.facing,
    frames: [], winStart: 0, t0: 0, aspect: 16 / 9, fpsTimes: [], loopHandle: 0, loopKind: '',
    recorder: null, chunks: [], recType: '', announced: [], count: 0, lastCueAt: -1e9,
    low: { L: null, R: null }, guardCueAt: -1e9, wakeLock: null, timers: [], bannerTimer: 0, lastResult: null,
  };
  const me = live;
  setView('live');
  setLivePhase('loading');
  el.liveStatus.textContent = 'Pokrećem kameru…';
  el.liveBar.style.width = '0%';
  el.liveBarWrap.classList.add('indet');
  updateSoundUI();
  clearOverlay();

  try { me.stream = await openCamera(me.facing); } catch (e) {
    if (me.cancelled) return;
    liveFail(cameraMessage(e)); return;
  }
  if (me.cancelled) { stopTracks(me.stream); return; }
  try { await attachStream(me); } catch {
    if (me.cancelled) return;
    liveFail(LIVE_MSG.other); return;
  }
  if (me.cancelled) return;

  el.liveStatus.textContent = 'Preuzimam model za praćenje tela…';
  try { me.tracker = await getTracker('lite'); } catch (e) {
    if (me.cancelled) return;
    liveFail((e && e.message) || MSG.tracker); return;
  }
  if (me.cancelled) return;
  me.tracker.newSequence();
  setLivePhase('preview');
  startLiveLoop(me);
}

async function attachStream(me) {
  const v = el.video;
  v.srcObject = me.stream;
  v.muted = true;
  v.playsInline = true;
  await waitForMetadata(v, 10000);
  await v.play();
  me.aspect = v.videoWidth && v.videoHeight ? v.videoWidth / v.videoHeight : 16 / 9;
  setStageAspect(me.aspect);
  el.stage.classList.toggle('mirror', me.facing === 'user');
  requestAnimationFrame(() => { sizeCanvas(); });
}

function stopTracks(stream) {
  if (stream) for (const t of stream.getTracks()) { try { t.stop(); } catch { /* ignore */ } }
}

async function flipCamera() {
  const me = live;
  if (!me || me.phase !== 'preview') return;
  stopLiveLoop(me);
  stopTracks(me.stream);
  me.facing = me.facing === 'user' ? 'environment' : 'user';
  prefs.facing = me.facing; savePrefs();
  try { me.stream = await openCamera(me.facing); await attachStream(me); } catch (e) {
    if (me.cancelled) return;
    liveFail(cameraMessage(e)); return;
  }
  if (me.cancelled) return;
  me.tracker.newSequence();
  startLiveLoop(me);
}

// ---- tracking loop

function startLiveLoop(me) {
  const v = el.video;
  let lastRaf = 0;
  const step = () => {
    if (me.cancelled || live !== me) return;
    liveFrame(me);
  };
  if (typeof v.requestVideoFrameCallback === 'function') {
    me.loopKind = 'vfc';
    const cb = () => { if (me.cancelled || live !== me || me.loopKind !== 'vfc') return; step(); me.loopHandle = v.requestVideoFrameCallback(cb); };
    me.loopHandle = v.requestVideoFrameCallback(cb);
  } else {
    me.loopKind = 'raf';
    const cb = (now) => {
      if (me.cancelled || live !== me || me.loopKind !== 'raf') return;
      if (now - lastRaf >= 1000 / 30) { lastRaf = now; step(); }
      me.loopHandle = requestAnimationFrame(cb);
    };
    me.loopHandle = requestAnimationFrame(cb);
  }
}

function stopLiveLoop(me) {
  const v = el.video;
  if (me.loopKind === 'vfc' && v.cancelVideoFrameCallback) { try { v.cancelVideoFrameCallback(me.loopHandle); } catch { /* ignore */ } }
  if (me.loopKind === 'raf') cancelAnimationFrame(me.loopHandle);
  me.loopKind = '';
}

function clearOverlay() {
  const c = el.overlay; c.getContext('2d').clearRect(0, 0, c.width, c.height);
}

function liveFrame(me) {
  const v = el.video;
  if (v.readyState < 2 || !v.videoWidth) return;
  const now = performance.now();
  let pose = null;
  try { pose = me.tracker.detect(v, now); } catch (e) { console.warn('detect', e); }
  // tracked frames per second, 1 s average
  if (pose) me.fpsTimes.push(now);
  while (me.fpsTimes.length && now - me.fpsTimes[0] > 1000) me.fpsTimes.shift();
  el.lvFps.textContent = `${me.fpsTimes.length} sl/s`;

  let colors = null;
  if (me.phase === 'round') {
    const t = (now - me.t0) / 1000;
    if (pose) me.frames.push({ t, lm: pose.lm, w: pose.w });
    el.lvClock.textContent = fmtClock(t);
    colors = liveAnalyse(me, t);
    if (t >= MAX_SECONDS) { finishLive(); return; }
  }
  drawPose(el.overlay.getContext('2d'), pose ? pose.lm : null, { aspect: me.aspect, mirror: me.facing === 'user', colors });
}

/** Sliding analysis of the last LIVE_WINDOW_S seconds: colours, guard band, announcements, guard cue. */
function liveAnalyse(me, tNow) {
  const fr = me.frames;
  while (me.winStart < fr.length && fr[me.winStart].t < tNow - LIVE_WINDOW_S) me.winStart++;
  const win = fr.slice(me.winStart);
  if (win.length < 5) { setBand(null, null, false); return null; }
  let r;
  try { r = analyze(win, { drill: prefs.drill, stance: prefs.stance, aspect: me.aspect }); } catch (e) { console.warn('live analyze', e); return null; }
  me.lastResult = r;
  const sr = r.series;
  const evs = Array.isArray(r.events) ? r.events : [];
  const lastT = win[win.length - 1].t;
  const fresh = tNow - lastT < 0.5;   // the last tracked frame is recent

  // announcements
  const winT0 = win[0].t;
  for (const ev of evs) {
    if (!(ev.tEnd <= tNow - ANNOUNCE_AFTER_S)) continue;
    if (ev.tStart < winT0 + 0.3 && me.winStart > 0) continue;   // cut by the window edge
    const seen = me.announced.some((a) => a.limb === ev.limb && a.side === ev.side && Math.abs(a.tPeak - ev.tPeak) < MATCH_PEAK_S);
    if (seen) continue;
    me.announced.push({ limb: ev.limb, side: ev.side, tPeak: ev.tPeak });
    announce(me, ev, tNow);
  }

  // colours and guard band from the last frame of the window
  const n = win.length;
  const ok = sr && sr.gh && sr.gh.L && sr.gh.L.length === n;
  if (!ok || !fresh) { setBand(null, null, false); return null; }
  const i = n - 1;
  const lines = linesOf(r);
  const inStrike = evs.find((ev) => lastT >= ev.tStart && lastT <= ev.tEnd) || null;
  const st = limbStates(sr, i, lastT, inStrike, lines);
  const lead = (r.meta && r.meta.leadSide) === 'R' ? 'R' : 'L';
  if (inStrike) setBand(null, null, true);
  else setBand(guardState(sr, lead, i, lines), guardState(sr, other(lead), i, lines), false);

  // guard cue: a hand low for GUARD_LOW_S outside strikes, repeated every GUARD_REPEAT_S
  for (const s of ['L', 'R']) {
    const g = inStrike ? null : guardState(sr, s, i, lines);
    if (g === 'r') { if (me.low[s] === null) me.low[s] = lastT; } else me.low[s] = null;
  }
  const lowFor = Math.max(...['L', 'R'].map((s) => (me.low[s] === null ? 0 : lastT - me.low[s])));
  if (lowFor >= GUARD_LOW_S && tNow - me.guardCueAt >= GUARD_REPEAT_S && tNow - me.lastCueAt >= CUE_GAP_S) {
    if (cue(me, tNow, 'guard', RULES.idle_guard_lead.shout, 'long')) me.guardCueAt = tNow;
  }
  return colorsFor(st);
}

function setBand(leadState, rearState, neutral) {
  const put = (node, stt) => {
    const b = node.querySelector('b');
    node.classList.toggle('up', !neutral && stt === 'g');
    node.classList.toggle('down', !neutral && stt === 'r');
    b.textContent = neutral || !stt ? '–' : (stt === 'g' ? 'Gore' : 'Nisko');
  };
  put(el.lvLead, leadState);
  put(el.lvRear, rearState);
}

function announce(me, ev, tNow) {
  me.count += 1;
  el.lvCount.textContent = String(me.count);
  const f = faultsOf(ev)[0];
  el.liveLastName.textContent = eventName(ev);
  el.liveLastChip.textContent = f ? RULES[f.rule].chip : 'čisto';
  el.liveLastChip.classList.toggle('ok', !f);
  el.liveLastChip.hidden = false;
  el.liveLast.classList.remove('waiting', 'flash');
  void el.liveLast.offsetWidth;   // restart the flash animation
  el.liveLast.classList.add('flash');
  if (f) cue(me, tNow, 'strike', RULES[f.rule].shout || RULES[f.rule].chip, 'double');
  else cue(me, tNow, 'clean', '', 'high');
}

// ---- sound

let audioCtx = null;
let voice = null;

function unlockAudio() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC && !audioCtx) audioCtx = new AC();
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
  } catch { audioCtx = null; }
  pickVoice();
  if (voice && window.speechSynthesis) {
    try { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; window.speechSynthesis.speak(u); } catch { /* ignore */ }
  }
}

function pickVoice() {
  try {
    const list = (window.speechSynthesis && window.speechSynthesis.getVoices()) || [];
    const by = (p) => list.find((v) => String(v.lang || '').toLowerCase().replace('_', '-').startsWith(p));
    voice = by('sr') || by('hr') || by('bs') || null;
  } catch { voice = null; }
}

function tone(freq, ms, delayMs = 0, gain = 0.5) {
  if (!audioCtx) return;
  try {
    const t = audioCtx.currentTime + delayMs / 1000;
    const o = audioCtx.createOscillator(); const g = audioCtx.createGain();
    o.type = 'sine'; o.frequency.value = freq;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.01);
    g.gain.setValueAtTime(gain, t + ms / 1000 - 0.02);
    g.gain.linearRampToValueAtTime(0, t + ms / 1000);
    o.connect(g); g.connect(audioCtx.destination);
    o.start(t); o.stop(t + ms / 1000 + 0.02);
  } catch { /* ignore */ }
}

function beep(kind) {
  if (kind === 'high') tone(1200, 120);
  else if (kind === 'double') { tone(330, 120); tone(330, 120, 200); }
  else if (kind === 'long') tone(260, 450);
  else if (kind === 'tick') tone(660, 120);
  else if (kind === 'go') tone(990, 450);
}

/** One cue: speech when a Serbian/Croatian/Bosnian voice exists, else beeps. Returns false when skipped. */
function cue(me, tNow, kind, text, beepKind) {
  if (!prefs.sound) { cueLog.push({ t: +tNow.toFixed(2), kind, text, how: 'muted' }); return true; }
  if (tNow - me.lastCueAt < CUE_GAP_S) { cueLog.push({ t: +tNow.toFixed(2), kind, text, how: 'skipped' }); return false; }
  me.lastCueAt = tNow;
  if (voice && text && window.speechSynthesis) {
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.voice = voice; u.lang = voice.lang; u.rate = 1.05; u.volume = 1;
      window.speechSynthesis.speak(u);
      cueLog.push({ t: +tNow.toFixed(2), kind, text, how: 'speech' });
      return true;
    } catch { /* fall through to beeps */ }
  }
  beep(beepKind);
  cueLog.push({ t: +tNow.toFixed(2), kind, text, how: `beep:${beepKind}` });
  return true;
}

// ---- countdown, round, recording

function beginCountdown() {
  const me = live;
  if (!me || me.phase !== 'preview') return;
  unlockAudio();
  setLivePhase('countdown');
  let n = 5;
  el.lvCountdown.textContent = String(n);
  if (prefs.sound) beep('tick');
  const timer = setInterval(() => {
    if (live !== me || me.cancelled) { clearInterval(timer); return; }
    n -= 1;
    if (n > 0) { el.lvCountdown.textContent = String(n); if (prefs.sound) beep('tick'); return; }
    clearInterval(timer);
    if (prefs.sound) beep('go');
    startRound(me);
  }, 1000);
  me.timers.push(timer);
}

function startRound(me) {
  me.frames = []; me.winStart = 0; me.announced = []; me.count = 0;
  me.low = { L: null, R: null }; me.guardCueAt = -1e9; me.lastCueAt = -1e9;
  el.lvCount.textContent = '0';
  el.lvClock.textContent = '0:00';
  el.liveLast.classList.remove('flash');
  el.liveLast.classList.add('waiting');
  el.liveLastName.textContent = 'Čekam prvi udarac';
  el.liveLastChip.hidden = true;
  setBand(null, null, false);
  me.chunks = [];
  me.recorder = null;
  if (typeof window.MediaRecorder === 'function') {
    const type = REC_TYPES.find((t) => { try { return MediaRecorder.isTypeSupported(t); } catch { return false; } }) || '';
    try {
      me.recorder = new MediaRecorder(me.stream, type ? { mimeType: type, videoBitsPerSecond: 2500000 } : { videoBitsPerSecond: 2500000 });
      me.recType = me.recorder.mimeType || type || 'video/webm';
      me.recorder.ondataavailable = (e) => { if (e.data && e.data.size) me.chunks.push(e.data); };
      me.recorder.start(1000);
    } catch (e) { console.warn('recorder', e); me.recorder = null; }
  }
  me.t0 = performance.now();
  setLivePhase('round');
  try {
    if (navigator.wakeLock && navigator.wakeLock.request) {
      navigator.wakeLock.request('screen').then((l) => { if (live === me) me.wakeLock = l; else l.release().catch(() => {}); }, () => {});
    }
  } catch { /* ignore */ }
}

function stopRecorder(me) {
  return new Promise((resolve) => {
    const rec = me.recorder;
    if (!rec || rec.state === 'inactive') { resolve(me.chunks.length ? new Blob(me.chunks, { type: me.recType }) : null); return; }
    const done = () => resolve(me.chunks.length ? new Blob(me.chunks, { type: me.recType || 'video/webm' }) : null);
    const timer = setTimeout(done, 3000);
    rec.onstop = () => { clearTimeout(timer); done(); };
    try { rec.stop(); } catch { clearTimeout(timer); done(); }
  });
}

/** Stop everything that belongs to live mode. keepVideo: leave the <video> as is (the report takes it over). */
function stopLive() {
  const me = live;
  if (!me) return;
  me.cancelled = true;
  live = null;
  stopLiveLoop(me);
  for (const t of me.timers) clearInterval(t);
  clearTimeout(me.bannerTimer);
  if (me.recorder && me.recorder.state !== 'inactive') { try { me.recorder.stop(); } catch { /* ignore */ } }
  stopTracks(me.stream);
  if (el.video.srcObject) el.video.srcObject = null;
  if (me.wakeLock) { me.wakeLock.release().catch(() => {}); me.wakeLock = null; }
  try { window.speechSynthesis && window.speechSynthesis.cancel(); } catch { /* ignore */ }
  el.stage.classList.remove('mirror');
  for (const n of [el.lvClock, el.lvCountBox, el.lvBand, el.liveLast, el.lvCountdown, el.lvFps]) n.hidden = true;
}

/** A recording from MediaRecorder often has duration Infinity until the end has been read once. */
function settleDuration(video) {
  return new Promise((resolve) => {
    if (Number.isFinite(video.duration)) { resolve(); return; }
    let timer = 0;
    const done = () => {
      clearTimeout(timer);
      video.removeEventListener('durationchange', onChange);
      try { video.currentTime = 0; } catch { /* ignore */ }
      resolve();
    };
    const onChange = () => { if (Number.isFinite(video.duration)) done(); };
    video.addEventListener('durationchange', onChange);
    timer = setTimeout(done, 3000);
    try { video.currentTime = 1e101; } catch { done(); }
  });
}

async function finishLive() {
  const me = live;
  if (!me || me.phase !== 'round') return;
  me.phase = 'stopping';
  stopLiveLoop(me);
  for (const t of me.timers) clearInterval(t);
  const blob = await stopRecorder(me);
  if (me.cancelled) return;
  const frames = me.frames;
  const aspect = me.aspect;
  const vw = el.video.videoWidth, vh = el.video.videoHeight;
  stopLive();
  if (frames.length < 10) { setView('work'); showError(MSG.nobody); return; }

  let result;
  try { result = analyze(frames, { drill: prefs.drill, stance: prefs.stance, aspect }); } catch (e) {
    console.error('analyze', e); setView('work'); showError(MSG.analysis); return;
  }
  const at = new Date();
  const duration = frames[frames.length - 1].t;
  let url = null;
  const v = el.video;
  if (blob) {
    url = URL.createObjectURL(blob);
    v.src = url;
    try { v.load(); } catch { /* ignore */ }
    try { await waitForMetadata(v, 8000); await settleDuration(v); } catch { URL.revokeObjectURL(url); url = null; v.removeAttribute('src'); }
  }
  if (session && session.url) URL.revokeObjectURL(session.url);
  const w = (url && v.videoWidth) || vw, h = (url && v.videoHeight) || vh;
  session = {
    url, frames, result, duration, aspect: w && h ? w / h : aspect, at, vw: w, vh: h,
    zoom: computeZoomBox(frames, w, h), live: true, blob: url ? blob : null, precise: false, noVideo: !url,
  };
  session.historyId = saveHistory(result, duration, at, { live: true });
  state.zoomed = true; state.phase = 'done';
  state.selId = null; state.speed = 0.5; state.wholeSpeed = 0.5;
  v.playbackRate = 0.5;
  setView('report');
  renderReport();
}

function preciseAnalysis() {
  if (!session || !session.blob) return;
  const blob = session.blob, id = session.historyId;
  onFile(blob, { live: true, historyId: id, at: session.at });
}

// ---------------------------------------------------------------- boot

function bind() {
  Object.assign(el, {
    viewHome: $('view-home'), viewWork: $('view-work'), viewReport: $('view-report'), btnTop: $('btn-top'),
    drillHint: $('drill-hint'), optGpu: $('opt-gpu'), gpuNote: $('gpu-note'), modelNote: $('model-note'),
    historyBlock: $('history-block'), historyList: $('history-list'), exampleBlock: $('example-block'), exampleStrip: $('example-strip'),
    stageWrap: $('stage-wrap'), stage: $('stage'), video: $('video'), overlay: $('overlay'),
    caption: $('caption'), capName: $('cap-name'), capChip: $('cap-chip'),
    workSlot: $('work-stage-slot'), reportSlot: $('report-stage-slot'),
    workPanel: $('work-panel'), workStatus: $('work-status'), workBar: $('work-bar'), workBarWrap: $('work-bar-wrap'),
    counters: $('counters'), cntFrames: $('cnt-frames'), cntMiss: $('cnt-miss'),
    workError: $('work-error'), workErrorMsg: $('work-error-msg'), btnBack: $('btn-back'),
    rMeta: $('r-meta'), fStrikes: $('f-strikes'), fClean: $('f-clean'), fCleanU: $('f-clean-u'), fGuard: $('f-guard'), fGuardU: $('f-guard-u'),
    rWarnings: $('r-warnings'), rFixesBlock: $('r-fixes-block'), rFixesTitle: $('r-fixes-title'), rFixes: $('r-fixes'), rClean: $('r-clean'),
    rundaAnchor: $('runda-anchor'), runda: $('runda'), strip: $('strip'), btnPlay: $('btn-play'), btnSpeed: $('btn-speed'), btnWhole: $('btn-whole'), btnZoom: $('btn-zoom'),
    readout: $('readout'), legendSkeleton: $('legend-skeleton'),
    ro1l: $('ro1-l'), ro1v: $('ro1-v'), ro1dot: $('ro1-dot'), ro2l: $('ro2-l'), ro2v: $('ro2-v'), ro2dot: $('ro2-dot'),
    ro3l: $('ro3-l'), ro3v: $('ro3-v'), ro3dot: $('ro3-dot'), pTime: $('p-time'),
    rEvents: $('r-events'), rGs: $('r-gs'), rGsBlock: $('r-gs-block'), btnNew: $('btn-new'),
    viewLive: $('view-live'), liveSlot: $('live-stage-slot'), btnLive: $('btn-live'), liveNote: $('live-note'),
    liveLoading: $('live-loading'), liveStatus: $('live-status'), liveBar: $('live-bar'), liveBarWrap: $('live-bar-wrap'),
    liveHint: $('live-hint'), livePre: $('live-pre'), liveRun: $('live-run'),
    btnLiveStart: $('btn-live-start'), btnLiveFlip: $('btn-live-flip'), btnLiveBack: $('btn-live-back'),
    btnLiveStop: $('btn-live-stop'), btnLiveSound: $('btn-live-sound'),
    lvFps: $('lv-fps'), lvClock: $('lv-clock'), lvCountBox: $('lv-count-box'), lvCount: $('lv-count'),
    liveLast: $('live-last'), liveLastName: $('live-last-name'), liveLastChip: $('live-last-chip'),
    lvCountdown: $('lv-countdown'), lvBand: $('lv-band'), lvLead: $('lv-lead'), lvRear: $('lv-rear'),
    btnPrecise: $('btn-precise'), legendStrip: $('legend-strip'),
  });

  // live mode: only on a standalone secure page
  el.btnLive.hidden = !LIVE_OK;
  el.liveNote.hidden = LIVE_OK;
  if (LIVE_OK) {
    const rec = document.querySelector('label[for="file-record"]');
    rec.classList.remove('btn-primary'); rec.classList.add('btn-secondary');
  }
  el.btnLive.addEventListener('click', startLive);
  el.btnLiveStart.addEventListener('click', beginCountdown);
  el.btnLiveFlip.addEventListener('click', flipCamera);
  el.btnLiveBack.addEventListener('click', goHome);
  el.btnLiveStop.addEventListener('click', () => {
    if (live && live.phase === 'round') finishLive(); else goHome();
  });
  el.btnLiveSound.addEventListener('click', () => {
    prefs.sound = !prefs.sound; savePrefs(); updateSoundUI();
    if (prefs.sound) unlockAudio(); else { try { window.speechSynthesis && window.speechSynthesis.cancel(); } catch { /* ignore */ } }
  });
  el.btnPrecise.addEventListener('click', preciseAnalysis);
  try { window.speechSynthesis && window.speechSynthesis.addEventListener('voiceschanged', pickVoice); } catch { /* ignore */ }
  window.addEventListener('pagehide', stopLive);

  buildChips($('drill-chips'), DRILLS, 'drill', (v) => { prefs.drill = v; savePrefs(); syncControls(); });
  buildChips($('stance-chips'), STANCES, 'stance', (v) => { prefs.stance = v; savePrefs(); });
  for (const id of ['model-full', 'model-lite']) {
    $(id).addEventListener('change', (e) => { if (e.target.checked) { prefs.model = e.target.value; savePrefs(); } });
  }
  el.optGpu.addEventListener('change', () => { prefs.gpu = el.optGpu.checked; savePrefs(); });
  const mb = (m) => Math.round(MODELS[m].megabytes + WASM_MEGABYTES);
  el.modelNote.textContent = `Precizno: oko ${mb('full')} MB pri prvom pokretanju. Brzo: oko ${mb('lite')} MB, manje tačno kod udaraca nogom.`;

  for (const id of ['file-record', 'file-pick']) {
    const input = $(id);
    input.addEventListener('change', () => {
      const file = input.files && input.files[0];
      input.value = '';
      if (file) onFile(file);
    });
  }

  el.btnTop.addEventListener('click', goHome);
  el.btnBack.addEventListener('click', goHome);
  el.btnNew.addEventListener('click', goHome);

  el.rFixes.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-ev]');
    if (b) selectEvent(Number(b.dataset.ev), { scroll: true });
  });
  el.rEvents.addEventListener('click', (e) => {
    const b = e.target.closest('button.ev');
    if (!b) return;
    selectEvent(Number(b.dataset.ev));
    if (!roundIsSticky() && el.runda.getBoundingClientRect().bottom < 0) scrollToRound();
  });

  el.btnPlay.addEventListener('click', () => {
    const v = el.video;
    if (v.paused) {
      if (v.ended || (!eventById(state.selId) && v.currentTime >= session.duration - 0.05)) v.currentTime = 0;
      v.playbackRate = state.speed;
      playVideo();
    } else v.pause();
  });
  el.btnSpeed.addEventListener('click', () => {
    state.speed = SPEEDS[(SPEEDS.indexOf(state.speed) + 1) % SPEEDS.length] || 0.5;
    el.video.playbackRate = state.speed;
    updateSpeedUI();
  });
  el.btnWhole.addEventListener('click', () => clearSelection({ play: true }));
  el.btnZoom.addEventListener('click', () => { state.zoomed = !state.zoomed; applyStageView(); });
  el.strip.addEventListener('click', onStripTap);
  el.strip.addEventListener('keydown', onStripKey);

  const v = el.video;
  v.addEventListener('play', updatePlayUI);
  v.addEventListener('pause', updatePlayUI);
  v.addEventListener('seeked', markDirty);
  v.addEventListener('ended', () => {
    if (state.view !== 'report') return;
    const sel = eventById(state.selId);
    if (sel) { v.currentTime = Math.max(0, sel.tStart - PAD_S); playVideo(); }
    updatePlayUI();
  });
  updatePlayUI();

  const ro = new ResizeObserver(() => {
    sizeCanvas(); markDirty();
    if (state.view === 'report') renderReportStrip();
    if (state.view === 'home') renderExampleStrip();
  });
  ro.observe(el.stage); ro.observe(el.strip); ro.observe(el.exampleStrip);

  window.__tiu = {
    get state() { return { ...state, prefs: { ...prefs } }; },
    get result() { return session ? session.result : null; },
    get zoom() { return session ? session.zoom : null; },
    get cues() { return cueLog.slice(); },
    get live() { return live ? { phase: live.phase, frames: live.frames.length, count: live.count, fps: live.fpsTimes.length, facing: live.facing } : null; },
    get liveOk() { return LIVE_OK; },
    get frames() { return session ? session.frames : (job && job.ctx ? job.ctx.frames : null); },
  };
}

function start(data) {
  if (started) return;
  started = true;
  prefs = { ...DEFAULT_PREFS, ...sanitizePrefs(storeGet(PREFS_KEY)), ...sanitizePrefs(data && data.prefs) };
  bind();
  setView('home');
}

window.claude?.hot?.snapshot(() => ({ prefs }));
window.claude?.hot?.ready ? window.claude.hot.ready(start) : start(window.claude?.hot?.data ?? {});
