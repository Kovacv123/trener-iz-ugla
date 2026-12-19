// pose.mjs — body tracking for the page, built on MediaPipe Pose Landmarker
// (@mediapipe/tasks-vision, pinned below).
//
// The page's content security policy lets scripts load from the jsDelivr CDN but only lets
// the page *fetch* its own files. So the library's JavaScript comes from the CDN, while its
// wasm binary (./vendor) and the model weights (./models) ship beside the page. The weights
// are base64 lines in JSON; the model bundle the library expects is assembled here.
//
//   const tracker = await createPoseTracker({ model: 'full', gpu: false, onProgress });
//   tracker.newSequence();                       // before each new video
//   const pose = tracker.detect(videoEl, tMs);   // null when nobody is in frame
//   pose.lm  Float32Array(132)  33 × [x, y, z, visibility], x/y normalised to the frame
//   pose.w   Float32Array(132)  33 × [x, y, z, visibility], metres, origin between the hips

const VENDOR_VERSION = '0.10.21';   // the wasm in ./vendor is from this exact version
const CDN = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VENDOR_VERSION}`;
const here = (p) => new URL(p, import.meta.url).href;

export const MODELS = {
  full: { parts: ['models/full_detector.json', 'models/full_landmarks.json'], megabytes: 12.5 },
  lite: { parts: ['models/lite_detector.json', 'models/lite_landmarks.json'], megabytes: 7.7 },
};
export const WASM_MEGABYTES = 9.6;

// ---------- downloads, with a best-effort cache so a second visit is quick ----------

const CACHE_NAME = 'trener-iz-ugla-pose-v1';

async function openCache() {
  try {
    if (!('caches' in self)) return null;
    return await caches.open(CACHE_NAME);
  } catch { return null; }
}

/** Fetch one of the page's own files as bytes, reporting progress. */
async function fetchBytes(path, cacheKey, onBytes) {
  const cache = await openCache();
  const keyUrl = cache ? new URL('/__pose_cache__/' + cacheKey, location.href).href : null;
  if (cache) {
    try {
      const hit = await cache.match(keyUrl);
      if (hit) {
        const buf = new Uint8Array(await hit.arrayBuffer());
        if (buf.byteLength > 0) { onBytes?.(buf.byteLength, buf.byteLength, true); return buf; }
      }
    } catch { /* fall through to the network */ }
  }
  const res = await fetch(here(path));
  if (!res.ok) throw new Error(`Fajl ${path} nije dostupan (HTTP ${res.status}).`);
  const total = Number(res.headers.get('content-length')) || 0;
  let buf;
  if (res.body && res.body.getReader) {
    const reader = res.body.getReader();
    const chunks = []; let loaded = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value); loaded += value.byteLength;
      onBytes?.(loaded, total, false);
    }
    buf = new Uint8Array(loaded);
    let o = 0; for (const c of chunks) { buf.set(c, o); o += c.byteLength; }
  } else {
    buf = new Uint8Array(await res.arrayBuffer());
    onBytes?.(buf.byteLength, buf.byteLength, false);
  }
  if (cache) {
    try { await cache.put(keyUrl, new Response(buf, { headers: { 'content-type': 'application/octet-stream' } })); } catch { /* quota or private mode: fine */ }
  }
  return buf;
}

// ---------- model weights: base64 lines -> bytes -> the bundle the library reads ----------

function decodeBase64Lines(jsonBytes) {
  const lines = JSON.parse(new TextDecoder().decode(jsonBytes));
  let total = 0;
  for (const s of lines) {
    let pad = 0;
    if (s.endsWith('==')) pad = 2; else if (s.endsWith('=')) pad = 1;
    total += (s.length / 4) * 3 - pad;
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const s of lines) {
    const bin = atob(s);
    for (let i = 0; i < bin.length; i++) out[o++] = bin.charCodeAt(i);
  }
  if (o !== total) throw new Error('Model je oštećen pri preuzimanju. Osveži stranicu.');
  return out;
}

let crcTable = null;
function crc32(bytes) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      crcTable[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Pack files, uncompressed, into the container format a .task model bundle uses. */
function packBundle(files) {
  const enc = new TextEncoder();
  const entries = files.map((f) => ({ name: enc.encode(f.name), data: f.data, crc: crc32(f.data) }));
  let size = 0;
  for (const e of entries) {
    const pad = (8 - ((size + 30 + e.name.length) % 8)) % 8; // keep each model 8-byte aligned in memory
    e.offset = size + pad;
    size = e.offset + 30 + e.name.length + e.data.length;
  }
  const cdOffset = size;
  for (const e of entries) size += 46 + e.name.length;
  const cdSize = size - cdOffset;
  size += 22;
  const out = new Uint8Array(size);
  const dv = new DataView(out.buffer);
  for (const e of entries) {
    let p = e.offset;
    dv.setUint32(p, 0x04034b50, true); dv.setUint16(p + 4, 20, true); dv.setUint16(p + 6, 0, true);
    dv.setUint16(p + 8, 0, true); dv.setUint16(p + 10, 0, true); dv.setUint16(p + 12, 0x21, true);
    dv.setUint32(p + 14, e.crc, true); dv.setUint32(p + 18, e.data.length, true); dv.setUint32(p + 22, e.data.length, true);
    dv.setUint16(p + 26, e.name.length, true); dv.setUint16(p + 28, 0, true);
    out.set(e.name, p + 30); out.set(e.data, p + 30 + e.name.length);
  }
  let p = cdOffset;
  for (const e of entries) {
    dv.setUint32(p, 0x02014b50, true); dv.setUint16(p + 4, 20, true); dv.setUint16(p + 6, 20, true);
    dv.setUint16(p + 8, 0, true); dv.setUint16(p + 10, 0, true); dv.setUint16(p + 12, 0, true); dv.setUint16(p + 14, 0x21, true);
    dv.setUint32(p + 16, e.crc, true); dv.setUint32(p + 20, e.data.length, true); dv.setUint32(p + 24, e.data.length, true);
    dv.setUint16(p + 28, e.name.length, true); dv.setUint16(p + 30, 0, true); dv.setUint16(p + 32, 0, true);
    dv.setUint16(p + 34, 0, true); dv.setUint16(p + 36, 0, true); dv.setUint32(p + 38, 0, true); dv.setUint32(p + 42, e.offset, true);
    out.set(e.name, p + 46);
    p += 46 + e.name.length;
  }
  dv.setUint32(p, 0x06054b50, true); dv.setUint16(p + 4, 0, true); dv.setUint16(p + 6, 0, true);
  dv.setUint16(p + 8, entries.length, true); dv.setUint16(p + 10, entries.length, true);
  dv.setUint32(p + 12, cdSize, true); dv.setUint32(p + 16, cdOffset, true); dv.setUint16(p + 20, 0, true);
  return out;
}

// ---------- the tracker ----------

function toFlat(list) {
  const a = new Float32Array(132);
  for (let i = 0; i < 33; i++) {
    const p = list[i];
    a[i * 4] = p.x; a[i * 4 + 1] = p.y; a[i * 4 + 2] = p.z; a[i * 4 + 3] = p.visibility ?? 0;
  }
  return a;
}

// The graphics-chip path is faster but could not be verified on every device, so it is
// opt-in and guarded: if a previous attempt never finished (page froze or was closed),
// the next visit goes straight to the processor path.
const GPU_FLAG = 'tiu.gpu.state'; // 'trying' | 'ok' | 'bad'
function gpuState() { try { return localStorage.getItem(GPU_FLAG) || ''; } catch { return ''; } }
function setGpuState(v) { try { localStorage.setItem(GPU_FLAG, v); } catch { /* storage unavailable */ } }
/** 'bad' when acceleration failed or froze on this device before. */
export function gpuHealth() { const s = gpuState(); return s === 'trying' || s === 'bad' ? 'bad' : (s === 'ok' ? 'ok' : 'unknown'); }
export function resetGpuHealth() { setGpuState(''); }

const WORK_LONG_SIDE = 720; // frames are scaled down to this before tracking: phones record 1080p–4K

/**
 * @param {{model?: 'full'|'lite', gpu?: boolean, onProgress?: (p: {stage: 'download'|'init', loaded: number, total: number, cached: boolean}) => void}} [opts]
 *   gpu: try graphics-chip acceleration first (falls back to the processor when it fails).
 */
export async function createPoseTracker(opts = {}) {
  const model = MODELS[opts.model] ? opts.model : 'full';
  const wantGpu = !!opts.gpu && gpuHealth() !== 'bad';
  const onProgress = opts.onProgress || (() => {});

  // The library moves every frame through WebGL, even when the model itself runs on the processor.
  let hasGl = false;
  try {
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl2') || probe.getContext('webgl');
    hasGl = !!gl;
    const lose = gl && gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();
  } catch { hasGl = false; }
  if (!hasGl) throw new Error('Ovaj pregledač nema uključen WebGL, koji je potreban za praćenje tela. Probaj u Chrome-u ili Safariju, ili na drugom uređaju.');

  // 1. download: wasm + two weight files, reported as one progress bar
  const jobs = [
    { path: 'vendor/vision_wasm_internal.wasm', key: `wasm-${VENDOR_VERSION}`, est: WASM_MEGABYTES * 1e6 },
    { path: MODELS[model].parts[0], key: `${model}-detector-1`, est: 3.95e6 },
    { path: MODELS[model].parts[1], key: `${model}-landmarks-1`, est: model === 'full' ? 8.59e6 : 3.76e6 },
  ];
  const state = jobs.map((j) => ({ loaded: 0, total: j.est, cached: false }));
  const report = () => onProgress({
    stage: 'download',
    loaded: state.reduce((s, x) => s + Math.min(x.loaded, x.total), 0),
    total: state.reduce((s, x) => s + x.total, 0),
    cached: state.every((x) => x.cached),
  });
  report();
  const [wasmBytes, detJson, lmkJson] = await Promise.all(jobs.map((j, i) => fetchBytes(j.path, j.key, (loaded, total, cached) => {
    state[i].loaded = loaded; if (total) state[i].total = total; state[i].cached = cached; report();
  })));

  // 2. init
  onProgress({ stage: 'init', loaded: 0, total: 1, cached: false });
  await new Promise((r) => setTimeout(r, 30)); // let the page paint the new status
  const bundle = packBundle([
    { name: 'pose_detector.tflite', data: decodeBase64Lines(detJson) },
    { name: 'pose_landmarks_detector.tflite', data: decodeBase64Lines(lmkJson) },
  ]);
  const wasmUrl = URL.createObjectURL(new Blob([wasmBytes], { type: 'application/wasm' }));
  const fileset = { wasmLoaderPath: `${CDN}/wasm/vision_wasm_internal.js`, wasmBinaryPath: wasmUrl };
  let PoseLandmarker;
  try {
    ({ PoseLandmarker } = await import(`${CDN}/vision_bundle.mjs`));
  } catch {
    URL.revokeObjectURL(wasmUrl);
    throw new Error('Biblioteka za praćenje tela nije mogla da se učita. Proveri internet vezu i probaj ponovo.');
  }

  const make = (delegate) => PoseLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetBuffer: bundle.slice(), delegate },
    runningMode: 'VIDEO',
    numPoses: 1,
    minPoseDetectionConfidence: 0.5,
    minPosePresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  });

  let lastTs = 0;
  const warmUp = (lmk) => {
    const c = document.createElement('canvas'); c.width = 256; c.height = 256;
    const g = c.getContext('2d'); g.fillStyle = '#777'; g.fillRect(0, 0, 256, 256);
    lmk.detectForVideo(c, ++lastTs);
    lmk.detectForVideo(c, ++lastTs);
  };

  let landmarker = null; let delegate = 'CPU';
  let lastError = null;
  for (const d of (wantGpu ? ['GPU', 'CPU'] : ['CPU'])) {
    try {
      if (d === 'GPU') setGpuState('trying');
      const lmk = await make(d);
      try { warmUp(lmk); } catch (e) { try { lmk.close(); } catch { /* ignore */ } throw e; }
      if (d === 'GPU') setGpuState('ok');
      landmarker = lmk; delegate = d; break;
    } catch (e) {
      lastError = e;
      if (d === 'GPU') setGpuState('bad');
    }
  }
  URL.revokeObjectURL(wasmUrl);
  if (!landmarker) {
    throw new Error('Praćenje tela nije moglo da se pokrene na ovom uređaju.' + (lastError && lastError.message ? ` (${lastError.message})` : ''));
  }
  onProgress({ stage: 'init', loaded: 1, total: 1, cached: false });

  const work = document.createElement('canvas');
  const workCtx = work.getContext('2d', { willReadFrequently: false });
  const sizeOf = (src) => [src.videoWidth || src.naturalWidth || src.width || 0, src.videoHeight || src.naturalHeight || src.height || 0];

  let seqBase = lastTs + 1;
  return {
    model,
    /** 'GPU' or 'CPU': what the tracker ended up running on. */
    get delegate() { return delegate; },
    /** Call before the first frame of every new video: timestamps may restart from 0. */
    newSequence() { seqBase = lastTs + 1000; },
    /**
     * Track the body in the frame the source is showing right now.
     * @param {HTMLVideoElement|HTMLCanvasElement|HTMLImageElement|ImageBitmap} source
     * @param {number} tMs media time of this frame in milliseconds
     * @returns {{lm: Float32Array, w: Float32Array} | null} null when nobody is found
     */
    detect(source, tMs) {
      let ts = seqBase + Math.max(0, Math.round(tMs));
      if (ts <= lastTs) ts = lastTs + 1;
      lastTs = ts;
      const [sw, sh] = sizeOf(source);
      if (!sw || !sh) return null;
      let input = source;
      const k = WORK_LONG_SIDE / Math.max(sw, sh);
      if (k < 1) {
        const w = Math.max(2, Math.round(sw * k)), h = Math.max(2, Math.round(sh * k));
        if (work.width !== w || work.height !== h) { work.width = w; work.height = h; }
        workCtx.drawImage(source, 0, 0, w, h);
        input = work;
      }
      const r = landmarker.detectForVideo(input, ts);
      if (!r || !r.landmarks || !r.landmarks.length || !r.worldLandmarks || !r.worldLandmarks.length) return null;
      return { lm: toFlat(r.landmarks[0]), w: toFlat(r.worldLandmarks[0]) };
    },
    close() { try { landmarker.close(); } catch { /* ignore */ } },
  };
}
