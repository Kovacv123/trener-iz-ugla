// analysis.mjs — pure analysis of a tracked kickboxing round (no DOM; node 22 and browsers).
// Input: frames { t, lm, w } as in CONTRACT.md. Output: strikes, faults per strike,
// round-level guard and stance figures, and the top fixes.
//
// Everything works in seconds (sampling is uneven, 15–30 fps with dropped frames) and every
// threshold lives in CONFIG. A rule whose joints are not usable over its window is "not
// applicable" for that strike, never a fault.

import { J, RULES } from './copy.js';

export const CONFIG = {
  minVis: 0.3,            // a joint is usable when its visibility ≥ this (self-occluded joints read 0.3–0.5)
  maxGap: 0.25,           // s; frame gaps longer than this are missing time (coverage, windows, derivatives)
  fillMax: 0.15,          // s; NaN runs up to this long are linearly interpolated
  faceUnitFallback: 0.4,  // FU = this × torso length when the nose is never usable (FU ≈ 0.2 m normally)

  stance: {
    margin: 0.08,         // m; |median lead-foot offset| needed to decide the stance
    liftMax: 0.1,         // both feet "on the floor" when |lift| < this
  },

  straight: {
    peakMin: 130,         // ° elbow at peak
    lookback: 0.6,        // s; the bent arm must be found this close before the peak
    startMax: 105,        // ° elbow counted as "still bent" at the start
    riseMin: 45,          // ° and at least this far below the peak (rise must be fast)
    raiseMin: 45,         // ° upper-arm raise at peak (arm points forward/up, not down)
    reachMin: 0.80,       // wrist–shoulder distance / arm length at peak
    aimMax: 45,           // ° median aim over tPeak ± aimWin must be ≤ this (punch where you look)
    aimWin: 0.05,         // s
    bothArms: 0.15,       // s; left and right candidates with tPeak this close are both dropped
    kickHold: 0.2,        // s; unreturned punch overlapping [kick tStart − this, tEnd] = balance arm, dropped
    overheadGh: 2.0,      // gh at tPeak above this = arm raised overhead, not a punch
    peakFrom: -0.1,       // s; extension is the raw (unsmoothed) max elbow over [tPeak + peakFrom, tPeak + peakTo]
    peakTo: 0.15,
    endMax: 100,          // ° elbow counted as "back" at the end
    endWait: 1.0,         // s; no return within this → tEnd = tPeak + endWait, metrics.returned = 0
    merge: 0.15,          // s; two peaks of the same arm closer than this are one punch
    holdTol: 6,           // °; tPeak = first frame within this of the maximum (held extension); 3° is inside the noise
  },

  arm: {
    // Round 8: one arm-strike detector (elbow peaks + wrist-speed bursts), classified by where the forearm points.
    mergeGap: 0.25,       // s; candidates of the same arm this close are one strike
    clusterMax: 0.6,      // s; a cluster never spans more than this
    teFrom: -0.1,         // s; extension moment te = max raw reach in [tp + teFrom, tp + teTo]
    teTo: 0.25,
    elbowWin: 0.1,        // s; elbow = raw max over te ± this
    straightAz: 40,       // ° forearm within this of the facing direction → straight
    straightElbow: 95,    // ° … with at least this elbow reading
    elbowRise: 20,        // ° … that rose at least this much over its median in [tp + baseFrom, tp + baseTo]
    straightReach: 0.6,   // … reach at te at least this
    reachRise: 0.15,      // … and reach rose this much over its median in [tp + baseFrom, tp + baseTo]
    elbowPeakAz: 60,      // ° an elbow-peak candidate (≥ 130°) is a straight unless faAz ≥ this
    hookAz: 55,           // ° forearm at least this far across the facing direction → hook
    hookInward: 0.5,      // faIn at the hook's peak ≥ this: forearm points across the body (keeps the hook past the aim test)
    hookElbowMin: 50,     // ° elbow at the hook's peak raise
    hookElbowMax: 135,
    uppercutElev: 55,     // ° forearm rising steeper than this → neither straight nor hook ('punch')
    uppercutElevMin: 30,  // ° … or rising steeper than this AND
    upperFold: 70,        // ° … more than this steeper than the upper arm (folded upward at the elbow), while
                          //   the elbow never straightens (raw max < straight.peakMin; a jab sampled mid-way
                          //   also shows the fold, but straightens within 0.1 s)
    depthMax: 0.5,        // |Δz| / |wrist − shoulder| at te ≥ this: elbow angle untrusted (extension, hook_angle n/a)
    startFrac: 0.3,       // reach timing: tStart/tEnd where reach crosses base + startFrac·(peak − base)
  },

  stroke: {
    // Round 9: arm strikes from the IMAGE landmarks (lm), split into strokes. Units: torso lengths (TL, the
    // image distance shoulder mid → hip mid, running median) and seconds.
    defaultAspect: 9 / 16, // used when opts.aspect is missing (portrait phone; the synthetic generator's default)
    scaleWin: 1.0,        // s; body scale S = running median of TL over ± this
    steadyMin: 0.7,       // frames whose S is outside [min, max] × the clip median are "unsteady" (walking to
    steadyMax: 1.4,       //   or from the phone): no strokes there
    rateHalf: 0.6,        // s; … also when S(t + rateHalf) / S(t − rateHalf) is outside [rateMin, rateMax]
    rateMin: 0.8,
    rateMax: 1.25,
    rateMinSpan: 0.4,
    rateSmooth: 0.2,
    runGap: 0.2,          // s; unsteady runs this close merge …
    runMin: 0.5,          // s; … and shorter runs are not walking      // s; the scale used for the rate test is a running median over ± this     // s; at the ends of the input the ratio is taken over the span available (≥ this)
    peakMin: 3.0,         // TL/s; a stroke grows around a step at least this fast
    maxV: 40,             // TL/s; strokes peaking faster are tracking jumps. The fastest real stroke measured is 35 (a rear hook, user clip B)
    frac: 0.3,            // … and keeps steps ≥ max(floor, frac × its peak)
    floor: 1.0,           // TL/s
    dirCos: 0.26,         // … whose direction is within ~75° of the peak step
    zigSpeed: 0.5,        // an out stroke right after a reversed stroke at least this fast (× its own peak) is jitter
    minL: 0.15,           // TL; strokes shorter than this are jitter (ignored when pairing out and back)
    outMaxDown: 45,       // °; out/punch strokes steeper than this below horizontal are not punches (see strokeArms)
    outL: 0.3, outRho: 0.4, outV: 3,       // out stroke of a straight: length, radiality, peak speed
    backL: 0.3, backRho: -0.4, backTurn: 140, // back stroke: length, radiality, direction change from the out stroke
    gapMin: 0.12,         // s; back stroke must start within max(gapMin, gapFrames × frame interval)
    gapFrames: 1.5,
    holdMax: 1.0,         // s; or after a hold at extension this long at most (wrist still, see holdMove)
    holdMove: 0.2,        // TL; the wrist moves less than this during the hold
    retFrac: 0.5,         // or the wrist drifts back (no stroke) to within this share of the out chord of its start
    heldV: 5,             // TL/s; an unreturned straight needs an out stroke at least this fast (a slow
                          //   out-and-stay is a hand being lowered or placed: app clip at 8 fps, 3.2 TL/s)
    holdMin: 0.25,        // s; an out stroke followed by a still wrist this long and no back stroke: an
                          //   unreturned straight (arm held out)
    swingL: 0.5, swingRho: 0.35, swingV: 7, // hook swing stroke
    bothSwing: 0.8,       // a hook/punch is dropped when the other arm makes a stroke ≥ this × as long during it,
    bothDir: 60,          //   within this many degrees of its own direction,
    bothDominant: 1.5,
    reactBack: 0.6,       // s; a straight/punch that reverses, within this, a stroke its arm made during the
                          //   other arm's hook swing is the hand returning to guard (reaction arm)    //   or ≥ this × as long in any direction
    swingOut: 0.3,        // TL; a swing whose wrist ends this much further out to the side than it began is not a hook
    swingTurn: 60,        // °; or a stroke turning this much (but less than backTurn) off an opening stroke
    hookGroup: 0.5,       // s; swing strokes of one arm this close are one hook
    punchL: 0.5, punchV: 6, punchRho: 0.2,  // fast outward stroke that is neither
    sameArm: 0.3,         // s; a punch stroke this close to a straight or hook of the same arm belongs to it
    pairWin: 0.2,         // s; events of the two arms this close compete (one arm at a time)
    comboMin: 0.12,       // s; … except two straights at least this far apart (a combination)
    bothRise: 0.25,       // TL; a straight is dropped when the other arm's image reach rises this much from its
    bothFrom: 0.3,        //   min over [tPeak − bothFrom, tPeak − bothTo] to tPeak ± 0.05 (both arms out at once)
    bothTo: 0.1,
    worldClear: 0.35,     // s; a world-only arm event needs no stroke event within ± this …
    settleMargin: 0.05,   // s; … and is reported only once its tPeak is worldClear + this before the last frame,
    spinBefore: 0.2,      // s; arm event dropped when the shoulder yaw moves ≥ spinTurn° from its value this long
    spinAfter: 0.5,       //   before the peak, at any time up to this long after the peak;
    spinTurn: 120,        //   °
    spinOpenTurn: 70,     // °; while that span is not complete: withheld when already turned this far …
    spinOpenRate: 300,    // °/s; … and still turning away this fast …
    spinRateWin: 0.1,     // s; … over the last this long
    settleStart: 1.0,     // s; and this after the first (a hook that would block it may begin before the input;
                          //   hookGroup 0.5 + worldClear 0.35, rounded up). Costs nothing live: events near the
                          //   start of a sliding window were announced long before
    fsDrop: 0.35,         // … and a foreshortening pulse: image arm length drops by ≥ this share
    fsFrom: 0.3,          // s; against its median over [tPeak − fsFrom, tPeak − fsTo]
    fsTo: 0.15,
    fsWin: 0.15,          // s; minimum searched over tPeak ± this
    fsRecover: 0.4,       // s; and recovers to ≥ fsBack × that median within this after the minimum
    fsBack: 0.8,
    corrL: 0.3,           // TL; … or a stroke of the same arm at least this long within ± corrWin of its tPeak
    corrWin: 0.3,         // s
    corrReach: 0.2,       // TL; … or the image reach rises this much (min over [tPeak − corrBefore, tPeak] →
    corrBefore: 0.4,      //   max over [tPeak − 0.1, tPeak + corrAfter])
    corrAfter: 0.15,
    corrPath: 0.5,        // TL; a world hook: or the wrist's image path over [tPeak − corrWin, tPeak + corrAfter]
    corrRho: 0.2,         // … moving away from its shoulder, and not already part of a stroke event
    inPlaneQ: 0.95,       // the arm's full image length = this quantile of its image length over the input
    inPlane: 0.9,         // `extension` is judged only when the image arm length at the apex is ≥ this × full
                          //   (suggested 0.85; measured ratios: user2 A straights 0.76–0.95, B 0.88–1.14)
                          //   (the arm lies roughly in the image plane; toward the lens both angles under-read)
    imgElbowMax: 145,     // °; `extension` is a fault only when the image elbow angle at the apex is below this too
                          //   (spec 140: in profile the image angle IS the elbow angle, so a 140–145° jab that the
                          //   150° rule faults would be let through; B crosses read 150–176° in the image)
  },

  hook: {
    speedMin: 3.0,        // shoulder-widths/s, wrist speed relative to shoulder mid (spec 4.0: realistic
                          //   synthetic hooks peak at 4.4–4.8, so 4.0 misses about half of them at 15 fps)
    straightClear: 0.25,  // s; no straight punch of the same arm within ± this
    kickClear: 0.3,       // s; no kick within ± this (arms swing for balance)
    raiseFrom: -0.15,     // s; peak raise is searched in [tp + raiseFrom, tp + raiseTo]
    raiseTo: 0.2,
    raiseMin: 55,         // ° peak raise ('free')
    raiseMinDrill: 40,    // ° peak raise (drill 'hook')
    riseMin: 25,          // ° rise over the baseline ('free')
    riseMinDrill: 20,     // ° rise over the baseline (drill 'hook')
    // Not in the spec: the peak must also clear the arm's clip-median raise (≈ its guard) by riseMin. A hand coming
    // back up from the belly rises 25° over its local baseline without ever going above the guard.
    baseFrom: -0.8,       // s; baseline = median raise in [tp + baseFrom, tp + baseTo]
    baseTo: -0.3,
    elbowMin: 50,         // ° elbow at peak raise
    elbowMax: 130,        // ° ('free')
    elbowMaxDrill: 150,   // ° (drill 'hook')
    startTol: 8,          // ° tStart = last time raise ≤ baseline + this
    startBack: 0.6,       // s; at most this far back
    endTol: 12,           // ° tEnd = first time raise ≤ baseline + this
    endWait: 1.0,         // s; at most this far on
    minGap: 0.35,         // s; one hook per arm per this
    aimMax: 45,           // ° median aim over [tPeak + aimFrom, tPeak + aimTo] must be ≤ this
    aimFrom: -0.1,
    aimTo: 0.2,
  },

  kick: {
    liftOn: 0.30,         // lift (leg lengths) that triggers a kick candidate
    liftOff: 0.08,        // lift counted as "foot down"
    liftPeakMin: 0.35,    // peak lift needed
    riseMax: 1.2,         // s; tPeak − tStart at most
    cap: 2.5,             // s; tEnd at most this after tStart
    kneeWin: 0.15,        // s; ± window around tPeak for the knee extension
    kneeMin: 120,         // ° max knee near the peak (below: knee raise / check, not a kick)
    minDur: 0.3,          // s; tEnd − tStart at least (shorter = tracking fragment)
    mergeGap: 0.25,       // s; same-leg fragments closer than this merge into one kick
    // Kick type from the plane the kicking leg folds in (yaw from monocular depth is unreliable).
    planeLiftFrac: 0.5,   // plane frames: lift ≥ this share of the peak lift (rise, peak and recoil)
    planeKneeMin: 60,     // ° knee must be bent this much for the plane to be defined
    planeKneeMax: 150,
    heightWin: 0.25,      // s; kick height = max |ankleL.y − ankleR.y| within tPeak ± this, whichever leg the
                          //   tracker calls it (survives single-frame left/right swaps at the fastest part)
    spinBefore: 0.9,      // s; spin yaw change is measured from tStart − this to tEnd
    spinShoulder: 240,    // ° |Δ shoulder yaw| needed for a spinning kick
    spinHip: 200,         // ° and |Δ hip yaw|
    sideVoteMin: 0.08,    // raw |lift| a frame needs to vote for the kicking side
    sideVoteWin: 0.25,    // s; side-vote weight grows to 1 at this distance from tPeak
    spinTwistMax: 120,    // ° hip line this far from the shoulder line = swapped hips (spin hip yaw only)
    spinTurnStart: 15,    // ° turn start = first time the shoulder yaw moved this far
    spinReach: 0.8,       // both arms "flung out" when reach[L] and reach[R] exceed this
    spinArmsMax: 0.15,
    spinArmBefore: 0.15,  // s; arm strikes with tPeak in [spin tStart − this, tEnd + spinArmAfter] are dropped
    spinArmAfter: 0.1,    // s of both arms out during the spin → spin_arms
    turnoverRound: 45,    // ° turnover ≥ this → round kick ('free')
    turnoverFront: 30,    // ° turnover ≤ this → front kick ('free'); in between / unknown → 'kick'
    lowFrac: 0.85,        // ankle height < lowFrac·LL → 'low'
    midTorso: 0.7,        // ankle height < LL + midTorso·TL → 'mid', else 'high'
  },

  rules: {
    // gh is measured at the WRIST; the fist sits ~0.5 FU above it (a good guard reads gh ≈ 0.0–0.2)
    guardOtherMin: -0.5,  // gh of the other hand during a punch
    guardOtherAfter: 0.15,// s after tPeak included in the window
    returnLowMin: -0.6,   // gh of the punching hand after the peak
    returnLowWin: 0.7,    // s after tPeak
    returnSlowMin: 0.45,  // s; return limit is max(this, factor × rise time)
    returnSlowFactor: 2.2,
    extensionMin: 150,    // ° elbow at peak (jab, cross)
    rotationMin: 10,      // ° shoulder turn tStart → tPeak (cross)
    hookRaiseMin: 65,     // ° upper-arm raise at hook peak
    hookElbowMax: 125,    // ° elbow at hook peak
    guardKickMin: -0.5,   // gh of the opposite hand during a kick
    guardKickSameMin: -0.6, // gh of the same-side hand during a front kick
    kickExtFront: 150,    // ° max knee near peak
    kickExtRound: 140,
    chamberMin: -0.35,    // kneeLift (0 = thigh horizontal, −1 = hanging)
    chamberKnee: 110,     // ° chamber height = max kneeLift over [tStart, tPeak] while the knee is folded ≤ this
    chamberNever: -1,     // kneeLift reported when the knee never folded that far (a straight-leg swing)
    turnoverMin: 40,      // ° leg turnover for a round kick (rule hip_turn)
    supportKneeMax: 172,  // ° median support knee near peak
    supportKneeWin: 0.1,  // s; ± around tPeak
    returnKickMax: 0.9,   // s; tEnd − tPeak
    leanFront: 40,        // ° trunk lean at peak (low and mid kicks only)
    leanRound: 60,
  },

  round: {
    activePad: 2.5,       // s; active time = union of [tPeak − pad, tPeak + pad]
    armBefore: 0.1,       // s; arm-strike exclusion [tStart − before, tEnd + after]
    armAfter: 0.3,
    guardDownGh: -0.45,   // hand counted "down" when wrist gh < this (fist below the collarbone)
    guardMinSeconds: 2,   // s of idle frames needed to judge the guard
    guardDownPct: 25,     // % down → idle_guard_* violated
    stanceKickPad: 0.3,   // s; stance frames exclude [kick tStart − pad, tEnd + pad]
    narrowW: 0.7,         // stance width (shoulder widths) below → narrow (front view underestimates the stagger)
    wideW: 2.4,           // above → wide
    kneeLocked: 172,      // ° both knees above → locked
    stanceMinSeconds: 2,
    narrowPct: 30,
    widePct: 30,
    lockedPct: 40,
  },

  balance: {
    // An arm strike while a knee is up is balance (hip and knee only, so it works with the ankles out of frame).
    kneeLiftMax: -0.6,    // drop the candidate when max kneeLift of either leg exceeds this (thigh > ~53° from hanging)
    from: -0.2,           // s; window [tPeak + from, tPeak + to]
    to: 0.15,
  },

  fixes: {
    max: 3,
    minRate: 0.25,        // per-strike rules need this violation rate
    fullAt: 3,            // per-strike score scales with min(1, applicable / fullAt)
    roundFactor: 1.5,     // round-level score = weight × pct/100 × this
  },

  warn: {
    shortClip: 8,         // s
    lowCoverage: 0.6,
    lowFps: 12,
    legsVisible: 0.5,     // share of frames with both ankles usable
  },
};

const SIDES = ['L', 'R'];
const OTHER = { L: 'R', R: 'L' };
const DEG = 180 / Math.PI;
const ROUND_RULES = ['idle_guard_lead', 'idle_guard_rear', 'stance_narrow', 'stance_wide', 'knees_locked'];
const USED = [J.nose, 7, 8, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32];

// ---------------------------------------------------------------- small math

const fin = Number.isFinite;
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scl = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const mid = (a, b) => (a && b ? [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2] : null);
const dist = (a, b) => (a && b ? len(sub(a, b)) : NaN);
function unit(a) {
  const l = len(a);
  return l > 1e-9 ? scl(a, 1 / l) : null;
}
/** Angle between two vectors in degrees. */
function angleBetween(a, b) {
  const la = len(a), lb = len(b);
  if (!(la > 1e-9 && lb > 1e-9)) return NaN;
  return Math.acos(Math.max(-1, Math.min(1, dot(a, b) / (la * lb)))) * DEG;
}
/** Angle at b in the chain a–b–c, degrees. */
const jointAngle = (a, b, c) => (a && b && c ? angleBetween(sub(a, b), sub(c, b)) : NaN);

function median(values) {
  // typed-array copy + native numeric sort (much faster than an Array with a comparator)
  const n = values.length, v = new Float64Array(n);
  let k = 0;
  for (let i = 0; i < n; i++) { const x = values[i]; if (fin(x)) v[k++] = x; }
  if (!k) return NaN;
  const w = v.subarray(0, k).sort();
  const h = k >> 1;
  return k % 2 ? w[h] : (w[h - 1] + w[h]) / 2;
}
const r1 = (x) => (fin(x) ? Math.round(x * 10) / 10 : x);
const r3 = (x) => (fin(x) ? Math.round(x * 1000) / 1000 : x);

// ---------------------------------------------------------------- input

function cleanFrames(frames) {
  const out = [];
  if (!Array.isArray(frames)) return out;
  let last = -Infinity;
  for (let idx = 0; idx < frames.length; idx++) {
    const f = frames[idx];
    if (!f || typeof f !== 'object') continue;
    const t = Number(f.t);
    if (!fin(t) || t <= last) continue;
    const w = f.w;
    if (!w || typeof w.length !== 'number' || w.length < 132) continue;
    const lm = f.lm && typeof f.lm.length === 'number' && f.lm.length >= 132 ? f.lm : null;
    out.push({ t, w, lm, idx });   // idx: position in the caller's array (series map back to it)
    last = t;
  }
  return out;
}

/** Usable world points per joint: Float64Array(3n), NaN where the joint is not usable. */
function extractPoints(fr) {
  const n = fr.length;
  const pts = {};
  for (const j of USED) {
    const a = new Float64Array(3 * n).fill(NaN);
    for (let i = 0; i < n; i++) {
      const w = fr[i].w, b = 4 * j;
      let v = Number(w[b + 3]);
      if (!fin(v) && fr[i].lm) v = Number(fr[i].lm[b + 3]);
      if (!(v >= CONFIG.minVis)) continue;
      const x = Number(w[b]), y = Number(w[b + 1]), z = Number(w[b + 2]);
      if (!fin(x) || !fin(y) || !fin(z)) continue;
      a[3 * i] = x; a[3 * i + 1] = y; a[3 * i + 2] = z;
    }
    pts[j] = a;
  }
  return pts;
}

// ---------------------------------------------------------------- time helpers

/** First index with t[i] ≥ x. */
function lowerBound(t, x) {
  let lo = 0, hi = t.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (t[m] < x) lo = m + 1; else hi = m;
  }
  return lo;
}
/** Index range [a, b] of frames with t0 ≤ t ≤ t1 (b < a when empty). */
function range(t, t0, t1) {
  return [lowerBound(t, t0 - 1e-9), lowerBound(t, t1 + 1e-9) - 1];
}

/** True when the series is finite on every frame of [t0, t1] and the window is covered without long gaps. */
function windowOK(t, s, t0, t1) {
  const [a, b] = range(t, t0, t1);
  if (b < a) return false;
  const g = CONFIG.maxGap;
  if (t[a] - t0 > g || t1 - t[b] > g) return false;
  for (let i = a; i <= b; i++) {
    if (!fin(s[i])) return false;
    if (i > a && t[i] - t[i - 1] > g) return false;
  }
  return true;
}
function minOver(t, s, t0, t1) {
  const [a, b] = range(t, t0, t1);
  let m = Infinity;
  for (let i = a; i <= b; i++) if (s[i] < m) m = s[i];
  return m === Infinity ? NaN : m;
}
function maxOver(t, s, t0, t1) {
  const [a, b] = range(t, t0, t1);
  let m = -Infinity, at = -1;
  for (let i = a; i <= b; i++) if (s[i] > m) { m = s[i]; at = i; }
  return { value: m === -Infinity ? NaN : m, index: at };
}
function medianOver(t, s, t0, t1) {
  const [a, b] = range(t, t0, t1);
  return b < a ? NaN : median(s.subarray(a, b + 1));
}

// ---------------------------------------------------------------- smoothing

/** Median of 3 on a scalar series; neighbours that are NaN or across a long gap are ignored
 *  (with fewer than two usable neighbours the value is kept). */
function median3(t, s) {
  const n = s.length, out = new Float64Array(n);
  const g = CONFIG.maxGap;
  for (let i = 0; i < n; i++) {
    const c = s[i];
    out[i] = c;
    if (!fin(c) || i === 0 || i === n - 1) continue;
    const a = s[i - 1], b = s[i + 1];
    if (!fin(a) || !fin(b) || t[i] - t[i - 1] > g || t[i + 1] - t[i] > g) continue;
    out[i] = Math.max(Math.min(a, b), Math.min(Math.max(a, b), c));
  }
  return out;
}

/** Median over the centre and up to `half` finite neighbours on each side, never across a long gap. */
function medianWide(t, s, half) {
  const n = s.length, out = new Float64Array(n), g = CONFIG.maxGap;
  for (let i = 0; i < n; i++) {
    out[i] = s[i];
    if (!fin(s[i])) continue;
    const v = [s[i]];
    for (let k = i - 1; k >= 0 && k >= i - half && t[k + 1] - t[k] <= g && fin(s[k]); k--) v.push(s[k]);
    for (let k = i + 1; k < n && k <= i + half && t[k] - t[k - 1] <= g && fin(s[k]); k++) v.push(s[k]);
    if (v.length >= 3) out[i] = median(v);
  }
  return out;
}

/** Linear fill of NaN runs whose hole (time between the valid neighbours, minus one frame step) ≤ fillMax. */
function fillShort(t, s, dt) {
  const n = s.length;
  let i = 0;
  while (i < n) {
    if (fin(s[i])) { i++; continue; }
    let j = i;
    while (j < n && !fin(s[j])) j++;
    if (i > 0 && j < n && t[j] - t[i - 1] - dt <= CONFIG.fillMax + 1e-9) {
      const t0 = t[i - 1], v0 = s[i - 1], v1 = s[j], span = t[j] - t0;
      for (let k = i; k < j; k++) s[k] = v0 + (v1 - v0) * ((t[k] - t0) / span);
    }
    i = j;
  }
  return s;
}

/** Unwrap an angle series in place with the given period (360 for directions, 180 for undirected lines). */
function unwrapDeg(s, period = 360) {
  let last = NaN;
  const half = period / 2;
  for (let i = 0; i < s.length; i++) {
    let v = s[i];
    if (!fin(v)) continue;
    if (fin(last)) {
      while (v - last > half) v -= period;
      while (v - last < -half) v += period;
    }
    s[i] = v;
    last = v;
  }
  return s;
}

// ---------------------------------------------------------------- derived series

function raw2aim(aim, s, i, face, v) {
  const h = unit([v[0], 0, v[2]]);
  if (h) aim[s][i] = angleBetween(face, h);
}

function derive(fr, t, pts) {
  const n = fr.length;
  const P = (j, i) => {
    const a = pts[j], x = a[3 * i];
    return x === x ? [x, a[3 * i + 1], a[3 * i + 2]] : null;
  };
  const sh = { L: J.shoulder.L, R: J.shoulder.R };

  // body dimensions (medians over the clip)
  const swA = [], tlA = [], upA = [], foA = [], thA = [], snA = [];
  for (let i = 0; i < n; i++) {
    const sL = P(11, i), sR = P(12, i);
    swA.push(dist(sL, sR));
    tlA.push(dist(mid(sL, sR), mid(P(23, i), P(24, i))));
    for (const s of SIDES) {
      upA.push(dist(P(J.shoulder[s], i), P(J.elbow[s], i)));
      foA.push(dist(P(J.elbow[s], i), P(J.wrist[s], i)));
      thA.push(dist(P(J.hip[s], i), P(J.knee[s], i)));
      snA.push(dist(P(J.knee[s], i), P(J.ankle[s], i)));
    }
  }
  const SW = median(swA), TL = median(tlA);
  const ARM = median(upA) + median(foA);
  const THIGH = median(thA);
  const LL = THIGH + median(snA);

  const F = () => new Float64Array(n).fill(NaN);
  const raw = {
    elbow: { L: F(), R: F() }, raise: { L: F(), R: F() }, reach: { L: F(), R: F() }, gh: { L: F(), R: F() },
    wspeed: { L: F(), R: F() }, knee: { L: F(), R: F() }, lift: { L: F(), R: F() }, kneeLift: { L: F(), R: F() },
    shYaw: F(), hipYaw: F(), lean: F(), stanceW: F(),
  };
  // aim[s]: horizontal angle between where the head faces and shoulder→wrist; raw (no fill), NaN without a face
  const aim = { L: F(), R: F() };
  // forearm direction (raw): faAz = horizontal angle from the facing direction, faElev = elevation above horizontal;
  // armDepth = |Δz| / |wrist − shoulder| (≥ 0.5: the arm points > 30° out of the image plane)
  const faAz = { L: F(), R: F() }, faElev = { L: F(), R: F() }, armDepth = { L: F(), R: F() };
  // faIn: share of the forearm's horizontal direction pointing across the body toward the other side (+1 = fully
  // inward, as a hook's; −1 = outward, as an arm flung out to the side)
  const faIn = { L: F(), R: F() };
  const uaElev = { L: F(), R: F() };   // elevation of the upper arm (elbow − shoulder)
  const U = new Array(n).fill(null);        // trunk axis per frame
  const rel = { L: new Array(n).fill(null), R: new Array(n).fill(null) }; // wrist − shoulderMid
  const faceA = [];

  for (let i = 0; i < n; i++) {
    const sL = P(11, i), sR = P(12, i), hL = P(23, i), hR = P(24, i);
    const sMid = mid(sL, sR), hMid = mid(hL, hR);
    const u = sMid && hMid ? unit(sub(sMid, hMid)) : null;
    U[i] = u;
    const nose = P(J.nose, i);
    if (u && nose) faceA.push(dot(sub(nose, sMid), u));
    const ear = mid(P(7, i), P(8, i));
    const face = nose && ear ? unit([nose[0] - ear[0], 0, nose[2] - ear[2]]) : null;
    if (face) {
      for (const s of SIDES) {
        const S0 = P(sh[s], i), W0 = P(J.wrist[s], i);
        if (S0 && W0) raw2aim(aim, s, i, face, sub(W0, S0));
      }
    }
    // facing: perpendicular to the shoulder line (cross(up, R − L), forward by anatomy), turned to agree with the
    // face, plus the face direction; whichever is available
    let fwd = sL && sR ? unit([-(sR[2] - sL[2]), 0, sR[0] - sL[0]]) : null;
    if (fwd && face && dot(fwd, face) < 0) fwd = scl(fwd, -1);
    const facing = fwd && face ? unit(add(fwd, face)) : fwd || face;
    for (const s of SIDES) {
      const S0 = P(sh[s], i), E0 = P(J.elbow[s], i), W0 = P(J.wrist[s], i);
      if (E0 && W0) {
        const fa = sub(W0, E0), hz = Math.hypot(fa[0], fa[2]);
        faElev[s][i] = Math.atan2(-fa[1], hz) * DEG;
        if (facing && hz > 1e-6) faAz[s][i] = angleBetween(facing, [fa[0], 0, fa[2]]);
        if (sL && sR && hz > 1e-6) {
          const lat = unit([sL[0] - sR[0], 0, sL[2] - sR[2]]);   // toward the body's left
          if (lat) faIn[s][i] = ((s === 'L' ? -1 : 1) * (fa[0] * lat[0] + fa[2] * lat[2])) / hz;
        }
      }
      if (S0 && W0) { const d = sub(W0, S0), l = len(d); if (l > 1e-6) armDepth[s][i] = Math.abs(d[2]) / l; }
      if (S0 && E0) { const ua = sub(E0, S0); uaElev[s][i] = Math.atan2(-ua[1], Math.hypot(ua[0], ua[2])) * DEG; }
    }
    if (u) raw.lean[i] = angleBetween(u, [0, -1, 0]);
    if (sL && sR) raw.shYaw[i] = Math.atan2(sR[2] - sL[2], sR[0] - sL[0]) * DEG;
    if (hL && hR) raw.hipYaw[i] = Math.atan2(hR[2] - hL[2], hR[0] - hL[0]) * DEG;
    const aL = P(27, i), aR = P(28, i);
    if (aL && aR) {
      raw.stanceW[i] = dist(aL, aR) / SW;
      raw.lift.L[i] = (aR[1] - aL[1]) / LL;  // y is down: positive = this ankle higher
      raw.lift.R[i] = (aL[1] - aR[1]) / LL;
    }
    for (const s of SIDES) {
      const S = P(sh[s], i), E = P(J.elbow[s], i), W = P(J.wrist[s], i);
      raw.elbow[s][i] = jointAngle(S, E, W);
      if (u && S && E) raw.raise[s][i] = angleBetween(sub(E, S), scl(u, -1));
      if (S && W) raw.reach[s][i] = dist(W, S) / ARM;
      if (W && sMid) rel[s][i] = sub(W, sMid);
      const H = P(J.hip[s], i), K = P(J.knee[s], i), A = P(J.ankle[s], i);
      raw.knee[s][i] = jointAngle(H, K, A);
      if (H && K) raw.kneeLift[s][i] = (H[1] - K[1]) / THIGH;
    }
  }

  let FU = median(faceA);
  if (!(FU > 0.05)) FU = CONFIG.faceUnitFallback * TL;
  for (let i = 0; i < n; i++) {
    const u = U[i];
    if (!u) continue;
    for (const s of SIDES) {
      const S = P(sh[s], i), W = P(J.wrist[s], i);
      if (S && W) raw.gh[s][i] = dot(sub(W, S), u) / FU;
    }
  }

  // wrist speed relative to shoulder mid, central difference by time
  const g = CONFIG.maxGap;
  for (const s of SIDES) {
    const r = rel[s];
    for (let i = 0; i < n; i++) {
      if (!r[i]) continue;
      let a = i - 1, b = i + 1;
      if (a < 0 || !r[a] || t[i] - t[a] > g) a = i;
      if (b >= n || !r[b] || t[b] - t[i] > g) b = i;
      if (a === b) continue;
      raw.wspeed[s][i] = len(sub(r[b], r[a])) / (t[b] - t[a]) / SW;
    }
  }
  // Burst speed for strike candidates: the larger one-sided difference to an adjacent frame (raw). At 10 fps a
  // jab is out and back in ~3 samples, and the central difference spans 0.2 s, i.e. most of the movement, so it
  // averages the burst away; the one-sided difference uses the frames actually available.
  const wburst = { L: F(), R: F() };
  for (const s of SIDES) {
    const r = rel[s];
    for (let i = 0; i < n; i++) {
      if (!r[i]) continue;
      let v = NaN;
      if (i > 0 && r[i - 1] && t[i] - t[i - 1] <= g) v = len(sub(r[i], r[i - 1])) / (t[i] - t[i - 1]) / SW;
      if (i < n - 1 && r[i + 1] && t[i + 1] - t[i] <= g) {
        const w = len(sub(r[i + 1], r[i])) / (t[i + 1] - t[i]) / SW;
        if (!(v >= w)) v = w;
      }
      wburst[s][i] = v;
    }
  }

  // smoothing: unwrap angles, median of 3, fill short holes
  const dts = [];
  for (let i = 1; i < n; i++) dts.push(t[i] - t[i - 1]);
  const dt = median(dts) || 0;
  // (mod 360, not as undirected lines mod 180: real monocular yaw jumps 70–120° between frames, and a
  // mod-180 unwrap then loses whole spins. Leg swaps are undone where it matters, in spinOf.)
  unwrapDeg(raw.shYaw);
  unwrapDeg(raw.hipYaw);
  const sm = (s) => fillShort(t, median3(t, s), dt);
  const S = {};
  for (const k of Object.keys(raw)) {
    if (k === 'lift') continue;
    S[k] = raw[k] instanceof Float64Array ? sm(raw[k]) : { L: sm(raw[k].L), R: sm(raw[k].R) };
  }
  // lift gets a wider median (5): left/right leg swaps of a few frames must not split or invent kicks
  S.lift = { L: fillShort(t, medianWide(t, raw.lift.L, 2), dt), R: fillShort(t, medianWide(t, raw.lift.R, 2), dt) };
  // Kicks are SEGMENTED on |lift| = |ankleL.y − ankleR.y| / LL: "one foot is high" does not depend on which leg
  // the tracker calls it, so left/right swaps at the fastest part of a kick cannot cut it up. The kicking side is
  // decided afterwards by vote.
  const absLift = Float64Array.from(raw.lift.L, (v) => Math.abs(v));
  S.liftAbs = fillShort(t, medianWide(t, absLift, 2), dt);
  S.liftAbsPk = sm(absLift);
  // ...but the median of 5 flattens a short kick peak at 15 fps, so heights and tPeak come from the median of 3
  S.liftPk = { L: sm(raw.lift.L), R: sm(raw.lift.R) };
  // unsmoothed angles for peak measurements: a median of 3 replaces a one-frame peak by its neighbours
  S.rawElbow = raw.elbow;
  S.rawLift = raw.lift;
  // |ankleL.y − ankleR.y| in metres, unsmoothed: kick height regardless of which leg the tracker calls it
  S.ankleDy = Float64Array.from(raw.lift.L, (v) => Math.abs(v) * LL);
  S.rawKnee = raw.knee;
  S.aim = aim;
  Object.assign(S, { faAz, faElev, faIn, uaElev, armDepth, wburst, rawReach: raw.reach });
  return { S, SW, TL, ARM, THIGH, LL, FU, P };
}

// ---------------------------------------------------------------- stance

function detectStance(n, P, rawLiftL, opts, warnings) {
  if (opts.stance === 'orthodox') return { stance: 'orthodox', source: 'manual' };
  if (opts.stance === 'southpaw') return { stance: 'southpaw', source: 'manual' };
  const ms = [];
  const horiz = (v) => (v ? unit([v[0], 0, v[2]]) : null);
  for (let i = 0; i < n; i++) {
    const aL = P(27, i), aR = P(28, i);
    if (!aL || !aR || !(Math.abs(rawLiftL[i]) < CONFIG.stance.liftMax)) continue;
    let f = [0, 0, 0], k = 0;
    const nose = P(J.nose, i), ear = mid(P(7, i), P(8, i));
    const h1 = nose && ear ? horiz(sub(nose, ear)) : null;
    if (h1) { f = add(f, h1); k++; }
    const toe = mid(P(31, i), P(32, i)), heel = mid(P(29, i), P(30, i));
    const h2 = toe && heel ? horiz(sub(toe, heel)) : null;
    if (h2) { f = add(f, h2); k++; }
    if (!k) continue;
    f = unit(f);
    if (!f) continue;
    ms.push(dot(sub(aL, aR), f));
  }
  const m = median(ms);
  if (m > CONFIG.stance.margin) return { stance: 'orthodox', source: 'auto', m };
  if (m < -CONFIG.stance.margin) return { stance: 'southpaw', source: 'auto', m };
  if (n > 0) warnings.push('stance_unsure');
  return { stance: 'orthodox', source: 'default', m };
}

// ---------------------------------------------------------------- strike detection

function detectStraights(t, S, side) {
  const C = CONFIG.straight, E = S.elbow[side], n = t.length, g = CONFIG.maxGap;
  const groups = new Map(); // start index → best peak index (peaks sharing a start are one punch)
  for (let i = 1; i < n - 1; i++) {
    const e = E[i];
    if (!(e >= C.peakMin) || !(e >= E[i - 1]) || !(e > E[i + 1])) continue;
    let start = -1;
    for (let k = i - 1; k >= 0 && t[i] - t[k] <= C.lookback + 1e-9; k--) {
      if (!fin(E[k]) || t[k + 1] - t[k] > g) break;
      if (E[k] <= C.startMax && E[k] <= e - C.riseMin) { start = k; break; }
    }
    if (start < 0) continue;
    const prev = groups.get(start);
    if (prev === undefined || E[prev] < e) groups.set(start, i);
  }
  let out = [];
  for (const [start, imax] of groups) {
    const peak = E[imax];
    let ip = start + 1;                       // held extension: first frame within holdTol of the max
    while (ip < imax && !(E[ip] >= peak - C.holdTol)) ip++;
    if (!(S.raise[side][ip] >= C.raiseMin) || !(S.reach[side][ip] >= C.reachMin)) continue;
    let iend = -1, known = true;
    for (let k = ip + 1; k < n && t[k] - t[ip] <= C.endWait + 1e-9; k++) {
      if (!fin(E[k]) || t[k] - t[k - 1] > g) { known = false; break; }
      if (E[k] <= C.endMax) { iend = k; break; }
    }
    if (iend < 0 && known && t[n - 1] - t[ip] < C.endWait) known = false; // clip ended first
    out.push({
      limb: 'arm', side, type: 'straight', iStart: start, iPeak: ip, peak,
      tStart: t[start], tPeak: t[ip], tEnd: iend >= 0 ? t[iend] : t[ip] + C.endWait,
      returned: iend >= 0 ? 1 : 0, returnKnown: iend >= 0 || known,
    });
  }
  out.sort((a, b) => a.tPeak - b.tPeak);
  const merged = [];
  for (const ev of out) {
    const last = merged[merged.length - 1];
    if (last && ev.tPeak - last.tPeak < C.merge) {
      if (ev.peak > last.peak) merged[merged.length - 1] = ev;
    } else merged.push(ev);
  }
  return merged;
}

const overlaps = (a0, a1, b0, b1) => a0 <= b1 && b0 <= a1;

/** Lift episodes of one leg: { is, ie (last index), ip, peak, returned, returnKnown }. */
function liftSegments(t, L, LP) {
  const C = CONFIG.kick, n = t.length, g = CONFIG.maxGap;
  const out = [];
  let i = 1;
  while (i < n) {
    if (!(L[i] > C.liftOn) || L[i - 1] > C.liftOn) { i++; continue; }
    // tStart: last time before the trigger with lift < liftOff
    let is = -1;
    for (let k = i - 1; k >= 0 && t[i] - t[k] <= C.cap; k--) {
      if (!fin(L[k]) || t[k + 1] - t[k] > g) break;
      if (L[k] < C.liftOff) { is = k; break; }
    }
    // tEnd: first time after with lift < liftOff, capped
    let ie = -1, k = i + 1, known = true;
    for (; k < n; k++) {
      if (!fin(L[k]) || t[k] - t[k - 1] > g) { known = false; break; }
      if (is >= 0 && t[k] - t[is] > C.cap) break;
      if (L[k] < C.liftOff) { ie = k; break; }
    }
    const last = ie >= 0 ? ie : Math.max(i, k - 1);
    i = last + 1;
    if (is < 0) continue;
    let ip = is;
    for (let q = is; q <= last; q++) if (LP[q] > LP[ip]) ip = q;
    out.push({ is, ie: last, ip, peak: LP[ip], returned: ie >= 0 ? 1 : 0, returnKnown: ie >= 0 || (known && k < n) });
  }
  // fragments separated by less than mergeGap are one kick (a NaN hole or a dip at the turn of a spin)
  const merged = [];
  for (const sg of out) {
    const p = merged[merged.length - 1];
    if (p && t[sg.is] - t[p.ie] < C.mergeGap) {
      if (sg.peak > p.peak) { p.ip = sg.ip; p.peak = sg.peak; }
      p.ie = sg.ie; p.returned = sg.returned; p.returnKnown = sg.returnKnown;
    } else merged.push({ ...sg });
  }
  return merged;
}

/** 90° − median tilt of the kicking leg's fold plane (0 = vertical plane, front kick; ~90 = shin swings flat).
 *  Frames: airborne (lift ≥ planeLiftFrac of the peak, the whole kick incl. recoil), knee folded 60–150°,
 *  and not a left/right swap (this leg's raw lift must say "in the air").
 *  ANALYSIS-2 uses [tStart + 0.4·rise, tPeak + 0.1]; for a low roundhouse the highest point is often the
 *  chamber, so that window holds only take-off frames (leg still folding in a vertical plane) and at 15 fps
 *  17 of 20 noise seeds turned one low kick of three into 'kick'. With this window: 1 of 20. */
function turnover(t, P, side, is, peak, ie, LP, RL) {
  const C = CONFIG.kick;
  let v = legTilts(P, side, is, ie, (i) => LP[i] >= C.planeLiftFrac * peak && RL[i] > C.liftOff);
  if (v.length < 2) v = legTilts(P, side, is, ie, (i) => LP[i] >= C.liftOn && RL[i] > C.liftOff);
  return v.length >= 2 ? 90 - median(v) : NaN;
}

function legTilts(P, side, a, b, use) {
  const C = CONFIG.kick;
  const tilts = [];
  for (let i = a; i <= b; i++) {
    if (!use(i)) continue;
    const H = P(J.hip[side], i), K = P(J.knee[side], i), A = P(J.ankle[side], i);
    const k = jointAngle(H, K, A);
    if (!(k >= C.planeKneeMin && k <= C.planeKneeMax)) continue;
    const u = sub(K, H), v = sub(A, K);
    const nrm = unit([u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]);
    if (nrm) tilts.push(Math.acos(Math.min(1, Math.abs(nrm[1]))) * DEG);
  }
  return tilts;
}

/** Median of up to 3 finite values starting at index i going in direction d. */
function med3At(s, i, d) {
  const v = [];
  for (let k = i; k >= 0 && k < s.length && v.length < 3; k += d) if (fin(s[k])) v.push(s[k]);
  return median(v);
}

/** Spinning kick: shoulder AND hip lines turn by spinShoulder / spinHip between tStart − spinBefore and tEnd.
 *  Returns { deg, hipDeg, iTurn } or null. */
function spinOf(t, S, P, k) {
  const C = CONFIG.kick;
  const ia = lowerBound(t, Math.max(t[0], k.tStart - C.spinBefore));
  const ie = k.iEnd;
  const sh0 = med3At(S.shYaw, ia, 1), sh1 = med3At(S.shYaw, ie, -1);
  // Hip line with left/right hip swaps undone: a hip line more than spinTwistMax away from the shoulder line
  // (mod 360) is a twist no body makes, so the tracker swapped the hips in that frame: turn it by 180°. The hip
  // line is otherwise unwrapped on its own (mod 360; real yaw can jump 70–120° between frames), so it stays
  // independent evidence against a phantom turn of the shoulders.
  const hy = new Float64Array(ie - ia + 1).fill(NaN);
  const wrap = (d) => ((((d + 180) % 360) + 360) % 360) - 180;
  for (let i = ia; i <= ie; i++) {
    const hL = P(J.hip.L, i), hR = P(J.hip.R, i), sL = P(J.shoulder.L, i), sR = P(J.shoulder.R, i);
    if (!hL || !hR) continue;
    let v = Math.atan2(hR[2] - hL[2], hR[0] - hL[0]) * DEG;
    if (sL && sR && Math.abs(wrap(v - Math.atan2(sR[2] - sL[2], sR[0] - sL[0]) * DEG)) > C.spinTwistMax) v += 180;
    hy[i - ia] = v;
  }
  unwrapDeg(hy);
  const hyS = median3(t.subarray(ia, ie + 1), hy);
  const hp0 = med3At(hyS, 0, 1), hp1 = med3At(hyS, hyS.length - 1, -1);
  const dSh = Math.abs(sh1 - sh0), dHp = Math.abs(hp1 - hp0);
  if (!(dSh >= C.spinShoulder && dHp >= C.spinHip)) return null;
  let iTurn = k.iStart;
  for (let i = ia; i <= ie; i++) if (Math.abs(S.shYaw[i] - sh0) >= C.spinTurnStart) { iTurn = i; break; }
  return { deg: dSh, hipDeg: dHp, iTurn: Math.min(iTurn, k.iStart) };
}

function detectKicks(t, S, dims) {
  const C = CONFIG.kick;
  const out = [];
  for (const sg of liftSegments(t, S.liftAbs, S.liftAbsPk)) {
    if (t[sg.ie] - t[sg.is] < C.minDur) continue;
    if (!(sg.peak >= C.liftPeakMin) || t[sg.ip] - t[sg.is] > C.riseMax) continue;
    // Side by vote over frames with raw |lift| ≥ sideVoteMin: each frame votes for the leg its raw lift calls high.
    // (ANALYSIS round 5 votes only with |lift| ≥ 0.3; the take-off and landing frames below that are the ones the
    // tracker does not swap, and in u720 kick 4 already 5 of 13 frames above 0.3 are swapped.)
    // Not the signed sum (ANALYSIS round 5): the tracker swaps legs at the fastest part, around the impact, where
    // |lift| is largest, so a sum lets a few swapped frames outvote the rest. Each vote is weighted by its
    // distance from tPeak (full weight from sideVoteWin away), so the clean rise and recoil frames decide.
    let vote = 0, sum = 0;
    for (let i = sg.is; i <= sg.ie; i++) {
      const v = S.rawLift.L[i];
      if (Math.abs(v) < C.sideVoteMin) continue;
      vote += Math.sign(v) * Math.min(1, Math.abs(t[i] - t[sg.ip]) / C.sideVoteWin);
      sum += v;
    }
    if (vote === 0) vote = sum;
    if (vote === 0) continue;
    const side = vote > 0 ? 'L' : 'R';
    // swap guard: only frames where the tracker agrees this leg is the high one
    const RL = S.rawLift[side], RK = S.rawKnee[side], RKo = S.rawKnee[OTHER[side]], LP = S.liftPk[side];
    const AL = S.liftAbsPk;
    // knee of the kicking leg in frame i: in a frame where the tracker swapped the legs (this side's raw lift
    // says "foot down"), the kicking leg is under the other label
    const knee = (i) => (RL[i] > C.liftOff ? RK[i] : RL[i] < -C.liftOff ? RKo[i] : NaN);
    // knee extension = max raw knee over tPeak ± kneeWin and over every frame where the foot is high
    // (≥ planeLiftFrac of peak). The spec's tPeak ± 0.15 s alone misses the impact of a low kick (whose highest
    // point is the chamber) and, when tPeak falls inside swapped frames, every unswapped frame near it.
    let ext = -Infinity;
    {
      const [a, b] = range(t, t[sg.ip] - C.kneeWin, t[sg.ip] + C.kneeWin);
      for (let i = a; i <= b; i++) if (knee(i) > ext) ext = knee(i);
    }
    for (let i = sg.is; i <= sg.ie; i++) if (AL[i] >= C.planeLiftFrac * sg.peak && knee(i) > ext) ext = knee(i);
    if (!(ext >= C.kneeMin)) continue;    // a lifted, bent leg is a knee raise or a check
    const hAbs = maxOver(t, S.ankleDy, t[sg.ip] - C.heightWin, t[sg.ip] + C.heightWin).value;
    const h = fin(hAbs) ? Math.max(hAbs, sg.peak * dims.LL) : sg.peak * dims.LL;
    const k = {
      limb: 'leg', side, type: 'kick', iStart: sg.is, iPeak: sg.ip, iEnd: sg.ie,
      tStart: t[sg.is], tPeak: t[sg.ip], tEnd: t[sg.ie], returned: sg.returned, returnKnown: sg.returnKnown,
      lift: h / dims.LL, h, kneeMax: ext,
    };
    k.spin = spinOf(t, S, dims.P, k);
    k.turnover = k.spin ? NaN : turnover(t, dims.P, side, sg.is, sg.peak, sg.ie, LP, RL);
    out.push(k);
  }
  return out;
}

/** Median (or min) of a raw series over a window; NaN when nothing finite. */
function statOver(t, s, t0, t1, fn) {
  const [a, b] = range(t, t0, t1);
  const v = [];
  for (let i = a; i <= b; i++) if (fin(s[i])) v.push(s[i]);
  return v.length ? fn(v) : NaN;
}

/** True when either knee is lifted around time tp (arm motion is balance). No usable knee → false. */
function kneeUp(t, S, tp) {
  const B = CONFIG.balance;
  const v = SIDES.map((s) => maxOver(t, S.kneeLift[s], tp + B.from, tp + B.to).value).filter(fin);
  return v.length > 0 && Math.max(...v) > B.kneeLiftMax;   // no usable knee → skip the check
}

/** The arm's clip-median raise (≈ its guard), cached on S. */
function usualRaise(S, side) {
  S._usualRaise ||= {};
  if (!(side in S._usualRaise)) S._usualRaise[side] = median(S.raise[side]);
  return S._usualRaise[side];
}

/** Hook shape around tp (the raise conditions of the old hook detector). null when it is not hook-shaped. */
function hookShape(t, S, side, tp, drill) {
  const C = CONFIG.hook, A = CONFIG.arm, R = S.raise[side], E = S.elbow[side], n = t.length;
  const isDrill = drill === 'hook';
  const raiseMin = isDrill ? C.raiseMinDrill : C.raiseMin;
  const riseMin = isDrill ? C.riseMinDrill : C.riseMin;
  const base = medianOver(t, R, tp + C.baseFrom, tp + C.baseTo);
  if (!fin(base)) return null;
  const pk = maxOver(t, R, tp + C.raiseFrom, tp + C.raiseTo);
  if (pk.index < 0 || !(pk.value >= raiseMin) || !(pk.value - base >= riseMin)) return null;
  if (!(pk.value - usualRaise(S, side) >= riseMin)) return null; // above the arm's usual (guard) raise
  const Ro = S.raise[OTHER[side]];                                // both arms going up together is not a hook
  if (maxOver(t, Ro, tp + C.raiseFrom, tp + C.raiseTo).value - medianOver(t, Ro, tp + C.baseFrom, tp + C.baseTo) >= riseMin) return null;
  const ip = pk.index, e = E[ip];
  if (!(e >= A.hookElbowMin && e <= (isDrill ? C.elbowMaxDrill : A.hookElbowMax))) return null;
  let is = -1, earliest = ip;
  for (let k = ip - 1; k >= 0 && t[ip] - t[k] <= C.startBack + 1e-9; k--) {
    if (!fin(R[k])) break;
    earliest = k;
    if (R[k] <= base + C.startTol) { is = k; break; }
  }
  if (is < 0) is = earliest;
  let ie = -1, latest = ip;
  for (let k = ip + 1; k < n && t[k] - t[ip] <= C.endWait + 1e-9; k++) {
    if (!fin(R[k])) break;
    latest = k;
    if (R[k] <= base + C.endTol) { ie = k; break; }
  }
  if (ie < 0) ie = latest;
  return { iStart: is, iPeak: ip, iEnd: ie, base, peakRaise: pk.value };
}

/** Reach-based timing for a strike whose elbow reading is not trusted: tPeak = te. */
function reachTiming(t, S, side, te, tp) {
  const A = CONFIG.arm, C = CONFIG.straight, Rr = S.rawReach[side], n = t.length, g = CONFIG.maxGap;
  const base = medianOver(t, S.reach[side], tp + CONFIG.hook.baseFrom, tp + CONFIG.hook.baseTo);
  const thr = (fin(base) ? base : 0) + A.startFrac * (Rr[te] - (fin(base) ? base : 0));
  let is = te;
  for (let k = te - 1; k >= 0 && t[te] - t[k] <= C.lookback + 1e-9; k--) {
    if (!fin(Rr[k]) || t[k + 1] - t[k] > g) break;
    is = k;
    if (Rr[k] <= thr) break;
  }
  let ie = -1, known = true;
  for (let k = te + 1; k < n && t[k] - t[te] <= C.endWait + 1e-9; k++) {
    if (!fin(Rr[k]) || t[k] - t[k - 1] > g) { known = false; break; }
    if (Rr[k] <= thr) { ie = k; break; }
  }
  if (ie < 0 && known && t[n - 1] - t[te] < C.endWait) known = false;
  return {
    iStart: is, iPeak: te, tStart: t[is], tPeak: t[te], tEnd: ie >= 0 ? t[ie] : t[te] + C.endWait,
    returned: ie >= 0 ? 1 : 0, returnKnown: ie >= 0 || known,
  };
}

// ---------------------------------------------------------------- round 9: strokes in the image

/** Image points (isotropic: x·aspect, y) for the joints strokes need; NaN where lm is missing or not usable. */
function imagePoints(fr, aspect) {
  const n = fr.length, out = {};
  for (const j of [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28]) {
    const a = new Float64Array(2 * n).fill(NaN);
    for (let i = 0; i < n; i++) {
      const lm = fr[i].lm;
      if (!lm) continue;
      const b = 4 * j, v = Number(lm[b + 3]), x = Number(lm[b]), y = Number(lm[b + 1]);
      if (!(v >= CONFIG.minVis) || !fin(x) || !fin(y)) continue;
      a[2 * i] = x * aspect; a[2 * i + 1] = y;
    }
    out[j] = a;
  }
  return out;
}

/** Running median of s over t ± w (only finite values): a sorted sliding window, O(n · window). */
function runningMedian(t, s, w) {
  const n = s.length, out = new Float64Array(n).fill(NaN), win = [];
  const ins = (v) => { let lo = 0, hi = win.length; while (lo < hi) { const m = (lo + hi) >> 1; if (win[m] < v) lo = m + 1; else hi = m; } win.splice(lo, 0, v); };
  const del = (v) => { let lo = 0, hi = win.length; while (lo < hi) { const m = (lo + hi) >> 1; if (win[m] < v) lo = m + 1; else hi = m; } win.splice(lo, 1); };
  let a = 0, b = 0;
  for (let i = 0; i < n; i++) {
    while (b < n && t[b] <= t[i] + w) { if (fin(s[b])) ins(s[b]); b++; }
    while (t[a] < t[i] - w) { if (fin(s[a])) del(s[a]); a++; }
    const L = win.length;
    if (L) out[i] = L % 2 ? win[L >> 1] : (win[(L >> 1) - 1] + win[L >> 1]) / 2;
  }
  return out;
}

/**
 * Image-space arm data: body scale S, wrist position q (torso lengths from the shoulder mid), reach r from the
 * own shoulder, image elbow angle, image arm length (|shoulder→elbow| + |elbow→wrist|) / S, steadiness.
 */
function imageArms(t, IP) {
  const C = CONFIG.stroke, n = t.length;
  const g = (j, i) => { const a = IP[j]; const x = a[2 * i]; return x === x ? [x, a[2 * i + 1]] : null; };
  const TL = new Float64Array(n).fill(NaN);
  const midX = new Float64Array(n).fill(NaN), midY = new Float64Array(n).fill(NaN);
  for (let i = 0; i < n; i++) {
    const a = g(11, i), b = g(12, i), c = g(23, i), d = g(24, i);
    if (!a || !b) continue;
    midX[i] = (a[0] + b[0]) / 2; midY[i] = (a[1] + b[1]) / 2;
    if (c && d) TL[i] = Math.hypot(midX[i] - (c[0] + d[0]) / 2, midY[i] - (c[1] + d[1]) / 2);
  }
  const S = runningMedian(t, TL, C.scaleWin);
  const Sg = median(S);
  // Unsteady = walking to or from the phone: body scale far from the clip median, or changing fast — the
  // ratio S(t + rateHalf) / S(t − rateHalf), re-scaled to the span available at the ends of the input.
  // (user2 A and B: 0.88–1.05 while striking, 0.65–0.80 walking away, 1.3–1.6 walking in.) No image → not unsteady.
  const unsteady = new Uint8Array(n), steady = new Uint8Array(n);
  // The rate is read on lightly smoothed lengths (± rateSmooth: the ± scaleWin median flattens a walk-in that
  // fills most of a short live window), and on several body segments at once, taking the median of their
  // ratios: walking scales all of them, a lean or a kick changes only some (stock clip a, high kicks leaning 73°).
  // Both the torso length and the median of the other segments must change: a spin changes the widths but not
  // the torso length (user's spin-kick clip), a lean changes the torso length but not the widths.
  const segs = [[11, 12], [23, 24], [11, 13], [12, 14], [13, 15], [14, 16], [23, 25], [24, 26], [25, 27], [26, 28]];
  const SRs = [runningMedian(t, TL, C.rateSmooth)];
  for (const [p, q] of segs) {
    const L = new Float64Array(n).fill(NaN);
    for (let i = 0; i < n; i++) { const a = g(p, i), b = g(q, i); if (a && b) L[i] = Math.hypot(a[0] - b[0], a[1] - b[1]); }
    SRs.push(runningMedian(t, L, C.rateSmooth));
  }
  for (let i = 0; i < n; i++) {
    if (!fin(S[i])) continue;
    let bad = !(S[i] >= C.steadyMin * Sg && S[i] <= C.steadyMax * Sg);
    if (!bad) {
      let a = lowerBound(t, t[i] - C.rateHalf), b = lowerBound(t, t[i] + C.rateHalf + 1e-9) - 1;
      const span = t[b] - t[a];
      if (span >= C.rateMinSpan) {
        const k = (2 * C.rateHalf) / span, out = (x) => x < C.rateMin || x > C.rateMax;
        const rs = [];
        for (let j = 1; j < SRs.length; j++) if (SRs[j][a] > 0 && SRs[j][b] > 0) rs.push(SRs[j][b] / SRs[j][a]);
        const rTL = SRs[0][a] > 0 && SRs[0][b] > 0 ? Math.pow(SRs[0][b] / SRs[0][a], k) : NaN;
        if (rs.length >= 3 && out(rTL) && out(Math.pow(median(rs), k))) bad = true;
      }
    }
    unsteady[i] = bad ? 1 : 0;
  }
  // Walking lasts: unsteady runs separated by ≤ runGap merge, and runs shorter than runMin are dropped (a spin
  // or a deep lean changes the torso's image length for 0.2–0.4 s: user's spin-kick clip, stock clip a).
  let i0 = -1;
  const runs = [];
  for (let i = 0; i <= n; i++) {
    if (i < n && unsteady[i]) { if (i0 < 0) i0 = i; continue; }
    if (i0 >= 0) { runs.push([i0, i - 1]); i0 = -1; }
  }
  const merged = [];
  for (const r of runs) {
    const last = merged[merged.length - 1];
    if (last && t[r[0]] - t[last[1]] <= C.runGap) last[1] = r[1]; else merged.push(r.slice());
  }
  unsteady.fill(0);
  for (const [a, b] of merged) if (t[b] - t[a] >= C.runMin) for (let i = a; i <= b; i++) unsteady[i] = 1;
  for (let i = 0; i < n; i++) steady[i] = fin(S[i]) && !unsteady[i] ? 1 : 0;
  const arm = {};
  for (const s of SIDES) {
    const sh = J.shoulder[s], el = J.elbow[s], wr = J.wrist[s];
    const qx = new Float64Array(n).fill(NaN), qy = new Float64Array(n).fill(NaN);
    const r = new Float64Array(n).fill(NaN), elbow = new Float64Array(n).fill(NaN), len2 = new Float64Array(n).fill(NaN);
    for (let i = 0; i < n; i++) {
      const W = g(wr, i), Sh = g(sh, i), E = g(el, i);
      if (!W || !(S[i] > 0) || !fin(midX[i])) continue;
      qx[i] = (W[0] - midX[i]) / S[i]; qy[i] = (W[1] - midY[i]) / S[i];
      if (Sh) r[i] = Math.hypot(W[0] - Sh[0], W[1] - Sh[1]) / S[i];
      if (Sh && E) {
        const u = [Sh[0] - E[0], Sh[1] - E[1]], v = [W[0] - E[0], W[1] - E[1]];
        const lu = Math.hypot(u[0], u[1]), lv = Math.hypot(v[0], v[1]);
        if (lu > 1e-9 && lv > 1e-9) elbow[i] = Math.acos(Math.max(-1, Math.min(1, (u[0] * v[0] + u[1] * v[1]) / (lu * lv)))) * DEG;
        len2[i] = (lu + lv) / S[i];
      }
    }
    // the arm's long-run full image length (95th percentile): the arm lying in the image plane
    const fl = Array.from(len2).filter(fin).sort((p, q) => p - q);
    const lenFull = fl.length ? fl[Math.min(fl.length - 1, Math.floor(C.inPlaneQ * (fl.length - 1)))] : NaN;
    arm[s] = { qx, qy, r, elbow, len: len2, lenFull };
  }
  return { S, steady, unsteady, arm };
}

/** Split one wrist's image path into strokes (greedy from the fastest step down). */
function strokesOf(t, A, steady) {
  const C = CONFIG.stroke, n = t.length, g = CONFIG.maxGap;
  const m = Math.max(0, n - 1);
  const dx = new Float64Array(m), dy = new Float64Array(m), sp = new Float64Array(m).fill(NaN);
  for (let k = 0; k < m; k++) {
    const dt = t[k + 1] - t[k];
    if (dt > g || !steady[k] || !steady[k + 1]) continue;
    dx[k] = A.qx[k + 1] - A.qx[k]; dy[k] = A.qy[k + 1] - A.qy[k];
    const v = Math.hypot(dx[k], dy[k]) / Math.max(dt, 1e-3);
    if (fin(v)) sp[k] = v;
  }
  const order = [];
  for (let k = 0; k < m; k++) if (sp[k] >= C.peakMin) order.push(k);
  order.sort((a, b) => sp[b] - sp[a]);
  const used = new Uint8Array(m), out = [];
  const cosTo = (k, ux, uy) => (dx[k] * ux + dy[k] * uy) / (Math.hypot(dx[k], dy[k]) || 1e-9);
  for (const k of order) {
    if (used[k]) continue;
    const thr = Math.max(C.floor, C.frac * sp[k]);
    const l = Math.hypot(dx[k], dy[k]) || 1e-9, ux = dx[k] / l, uy = dy[k] / l;
    let a = k, b = k;
    while (a - 1 >= 0 && !used[a - 1] && sp[a - 1] >= thr && cosTo(a - 1, ux, uy) > C.dirCos) a--;
    while (b + 1 < m && !used[b + 1] && sp[b + 1] >= thr && cosTo(b + 1, ux, uy) > C.dirCos) b++;
    for (let q = a; q <= b; q++) used[q] = 1;
    const i0 = a, i1 = b + 1;
    const cx = A.qx[i1] - A.qx[i0], cy = A.qy[i1] - A.qy[i0], L = Math.hypot(cx, cy);
    if (!(L > 1e-6)) continue;
    // faster than a fist moves (real hooks ≤ 23 TL/s): a tracking jump or camera motion, not a stroke
    if (sp[k] > C.maxV) continue;
    out.push({ i0, i1, t0: t[i0], t1: t[i1], cx, cy, L, vpk: sp[k], rho: (A.r[i1] - A.r[i0]) / L });
  }
  return out.sort((p, q) => p.t0 - q.t0);
}

/** Angle between two strokes' chords, degrees. */
const turnDeg = (a, b) => Math.acos(Math.max(-1, Math.min(1, (a.cx * b.cx + a.cy * b.cy) / (a.L * b.L)))) * DEG;

/** Wrist still for a while after index i: max displacement from q[i] over (t[i], t[i] + dur]. */
function stillAfter(t, A, i, dur) {
  let mx = 0, k = i + 1;
  for (; k < t.length && t[k] - t[i] <= dur + 1e-9; k++) {
    const d = Math.hypot(A.qx[k] - A.qx[i], A.qy[k] - A.qy[i]);
    if (!fin(d)) return Infinity;
    if (d > mx) mx = d;
  }
  return k - 1 > i && t[k - 1] - t[i] >= dur - 1e-9 ? mx : Infinity;
}

/**
 * Arm events from strokes: straights (out + reversed back, or out + hold), hooks (swing strokes ~circling the
 * shoulder), punches (fast outward strokes that are neither). One arm at a time.
 */
function strokeArms(t, IA, drill) {
  const C = CONFIG.stroke, n = t.length;
  const dts = [];
  for (let i = 1; i < n; i++) dts.push(t[i] - t[i - 1]);
  const gap = Math.max(C.gapMin, C.gapFrames * (median(dts) || 0));
  const evs = [];
  for (const side of SIDES) {
    const A = IA.arm[side], st = strokesOf(t, A, IA.steady);
    IA.strokes = IA.strokes || {};
    IA.strokes[side] = st;
    const taken = new Set();
    // a punch's fist does not dive steeply in the image (camera at or below head height): an "out" stroke more
    // than outMaxDown° below horizontal is the other hand pulled back toward the body while the rear hand strikes
    const down = (s) => Math.atan2(s.cy, s.cx) * DEG;   // y is down: +90 = straight down
    const notDiving = (s) => { const d = down(s); return !(d > C.outMaxDown && d < 180 - C.outMaxDown); };
    // … and its start must be seen: a stroke that begins at the first frame (or right after a gap) may be the
    // tail of a movement whose start is unknown (app clip at 8 fps: hands lowered from 0.04 s on)
    const seenStart = (s) => s.i0 > 0 && t[s.i0] - t[s.i0 - 1] <= CONFIG.maxGap && fin(A.qx[s.i0 - 1]);
    const isOut = (s) => s.L >= C.outL && s.rho >= C.outRho && s.vpk >= C.outV && notDiving(s) && seenStart(s);
    // 1. straights
    for (let a = 0; a < st.length; a++) {
      const o = st[a];
      if (taken.has(o) || !isOut(o)) continue;
      let back = null, held = false;
      for (let b = a + 1; b < st.length; b++) {
        const k = st[b];
        if (k.t0 - o.t1 > C.holdMax) break;
        if (k.L < C.minL) continue;        // jitter strokes between out and back do not break the pair
        const okBack = k.L >= C.backL && k.rho <= C.backRho && turnDeg(o, k) >= C.backTurn;
        if (k.t0 - o.t1 <= gap + 1e-9) { if (okBack) back = k; break; }
        // a later back stroke counts only after a hold at extension (wrist still in between)
        if (okBack && Math.hypot(A.qx[k.i0] - A.qx[o.i1], A.qy[k.i0] - A.qy[o.i1]) < C.holdMove &&
            stillAfter(t, A, o.i1, Math.max(0, k.t0 - o.t1 - 1e-6)) < C.holdMove) { back = k; held = true; }
        break;
      }
      let returned = 1, tEnd, iEnd;
      // a slow return (no stroke: the wrist drifts back toward where the out stroke began)
      let iRet = -1;
      if (!back) {
        const nextBig = st.find((k) => k.t0 >= o.t1 - 1e-9 && k.L >= C.backL);
        for (let i = o.i1 + 1; i < n && t[i] - t[o.i1] <= C.holdMax + 1e-9; i++) {
          if (nextBig && t[i] > nextBig.t0) break;
          const d = Math.hypot(A.qx[i] - A.qx[o.i0], A.qy[i] - A.qy[o.i0]);
          if (!fin(d)) break;
          if (d <= C.retFrac * o.L) { iRet = i; break; }
        }
      }
      if (back) { tEnd = back.t1; iEnd = back.i1; taken.add(back); }
      else if (iRet >= 0) { tEnd = t[iRet]; iEnd = iRet; }
      else if (o.vpk >= C.heldV && stillAfter(t, A, o.i1, C.holdMin) < C.holdMove) {
        // arm held out, no return seen within holdMax
        returned = 0; tEnd = o.t1 + CONFIG.straight.endWait; iEnd = -1;
      } else continue;
      taken.add(o);
      evs.push({ side, type: 'straight', iStart: o.i0, iPeak: o.i1, iEnd, tStart: o.t0, tPeak: o.t1, tEnd,
        returned, returnKnown: returned === 1 || t[n - 1] - o.t1 >= CONFIG.straight.endWait, vpk: o.vpk, L: o.L,
        rhoOut: o.rho, rhoBack: back ? back.rho : NaN, held, outDir: Math.atan2(o.cy, o.cx) * DEG, stroke: o,
        outSide: Math.abs(A.qx[o.i1]) - Math.abs(A.qx[o.i0]), outEndX: A.qx[o.i1], outStartX: A.qx[o.i0] });
    }
    // 2. hooks: swing strokes grouped
    // A swing is a stroke that circles the shoulder (|ρ| small). At low frame rates one step spans the whole arc
    // and its chord reads ρ ≈ −0.7 (B lite/full at 10 fps); there the swing is recognised instead by turning
    // (swingTurn…backTurn) off an opening stroke rather than reversing as a straight's back stroke does.
    const turnsOff = (k) => {
      const i = st.indexOf(k);
      const prev = st.slice(0, i).reverse().find((x) => x.L >= C.minL);
      if (!prev || k.t0 - prev.t1 > gap + 1e-9 || !(prev.rho >= C.punchRho) || taken.has(prev)) return false;
      const d = turnDeg(prev, k);
      return d >= C.swingTurn && d < C.backTurn;
    };
    // … and a hook's swing comes across the front of the body (|qx| does not grow: an arm flung out to the side
    // for balance does) and does not dive (a dip before an uppercut does)
    const inward = (k) => !(Math.abs(A.qx[k.i1]) > Math.abs(A.qx[k.i0]) + C.swingOut);
    const swings = st.filter((k) => !taken.has(k) && k.L >= C.swingL && k.vpk >= C.swingV && inward(k) && notDiving(k) &&
      (Math.abs(k.rho) < C.swingRho || turnsOff(k)));
    let grp = [];
    const flush = () => {
      if (!grp.length) return;
      const best = grp.reduce((p, q) => (q.vpk > p.vpk ? q : p));
      const first = grp[0], last = grp[grp.length - 1];
      for (const k of grp) taken.add(k);
      evs.push({ side, type: 'hook', iStart: first.i0, iPeak: best.i1, iEnd: last.i1, tStart: first.t0, tPeak: best.t1,
        tEnd: last.t1, returned: 1, returnKnown: true, vpk: best.vpk, L: best.L, rhoOut: best.rho, stroke: best, swings: grp.slice() });
      grp = [];
    };
    for (const k of swings) {
      if (grp.length && k.t0 - grp[grp.length - 1].t1 > C.hookGroup) flush();
      grp.push(k);
    }
    flush();
    // 3. punches
    for (const k of st) {
      if (taken.has(k) || !(k.L >= C.punchL && k.vpk >= C.punchV && k.rho >= C.punchRho) || !notDiving(k)) continue;
      taken.add(k);
      evs.push({ side, type: 'punch', iStart: k.i0, iPeak: k.i1, iEnd: k.i1, tStart: k.t0, tPeak: k.t1, tEnd: k.t1,
        returned: 0, returnKnown: false, vpk: k.vpk, L: k.L, rhoOut: k.rho, stroke: k });
    }
    for (const k of taken) k.used = true;   // strokes read as (part of) a strike cannot corroborate a world event
  }
  // a punch stroke right before or after a straight or hook of the same arm is part of it (a hook's opening
  // stroke, ρ ≈ +0.3…+0.5, turns into the swing; the wind-up or the follow-through of a straight)
  for (const e of evs) {
    if (e.type !== 'punch') continue;
    const host = evs.find((h) => h !== e && h.side === e.side && h.type !== 'punch' && !h.dropped &&
      e.tPeak >= h.tStart - C.sameArm && e.tStart <= h.tEnd + C.sameArm);
    if (!host) continue;
    e.dropped = true;
    if (host.type === 'hook' && e.tStart < host.tStart) { host.tStart = e.tStart; host.iStart = e.iStart; }
  }
  // every stroke strike candidate, before the plausibility drops below, blocks world-only events near it: the
  // image saw that arm move there, and it was not a punch thrown at the camera
  IA.candidates = evs.filter((e) => e.type !== 'straight').map((e) => e.tPeak);
  // a "hook" or punch while the other arm swings as far at the same time is both arms flung (balance, stretching), not a
  // hook: during a real hook the other wrist moves too, but much less (L 0.3–0.65 against the hook's 0.43–1.53)
  for (const e of evs) {
    if (e.type === 'straight') continue;      // (straights: see "both arms thrown out together" below)
    const other = IA.strokes[OTHER[e.side]] || [];
    // … moving the same way in the image (both hands carried together); a hand pulled back while the other
    // strikes moves the opposite way (B rear hooks: −34° against 138°)
    const st0 = e.stroke;
    // … and any stroke of the other arm far longer than this one makes this one the passive arm
    if (other.some((k) => k.t1 >= e.tStart - 0.1 && k.t0 <= e.tEnd + 0.1 && k.L >= C.swingL &&
      ((k.L >= C.bothSwing * e.L && (!st0 || turnDeg(st0, k) <= C.bothDir)) || k.L >= C.bothDominant * e.L))) e.dropped = true;
  }
  // round 10: the reaction arm — a straight or punch whose out stroke overlaps a swing stroke of a hook of the
  // other arm in time, and is shorter than that swing, is the other hand moving with the body's turn
  for (const e of evs) {
    if (e.type === 'hook' || !e.stroke) continue;
    const o = e.stroke;
    const hooks = evs.filter((h) => h.type === 'hook' && !h.dropped && h.side !== e.side);
    if (hooks.some((h) => h.swings.some((w) => w.t0 < o.t1 && o.t0 < w.t1 && o.L < w.L))) e.dropped = true;
    // … or it brings the hand back: it reverses a stroke this arm made during the other arm's swing, shortly before
    const mine = IA.strokes[e.side] || [];
    if (hooks.some((h) => h.swings.some((w) => mine.some((p) => p !== o && p.L >= C.backL && p.t0 < w.t1 && w.t0 < p.t1 &&
      o.t0 >= p.t1 - 1e-9 && o.t0 - p.t1 <= C.reactBack && turnDeg(p, o) >= C.backTurn)))) e.dropped = true;
  }
  for (let k = evs.length - 1; k >= 0; k--) if (evs[k].dropped) evs.splice(k, 1);
  // drill conventions: straight drill reports no hooks, hook drill counts every non-straight swing as a hook
  for (const e of evs) {
    if (drill === 'straight' && e.type === 'punch') e.type = 'straight';
    if (drill === 'hook' && e.type === 'punch') e.type = 'hook';
  }
  const list = evs.filter((e) => !(drill === 'straight' && e.type === 'hook') && !(drill === 'hook' && e.type === 'straight'));
  // 4. one arm at a time
  list.sort((p, q) => q.vpk * q.L - p.vpk * p.L);
  const keep = [];
  for (const e of list) {
    const rival = keep.find((k) => k.side !== e.side && Math.abs(k.tPeak - e.tPeak) <= C.pairWin);
    if (!rival) { keep.push(e); continue; }
    if (rival.type === 'straight' && e.type === 'straight' && Math.abs(rival.tPeak - e.tPeak) >= C.comboMin) keep.push(e);
    // otherwise the stronger (already kept) one wins; a hook also suppresses a weaker non-straight
  }
  // both arms thrown out together (stretch): two straights closer than comboMin are both dropped, and so is a
  // straight while the other arm's image reach rises as much at the same time (that arm may make no stroke)
  const otherRises = (e) => {
    const R2 = IA.arm[OTHER[e.side]].r;
    const now = maxOver(t, R2, e.tPeak - 0.05, e.tPeak + 0.05).value, before = minOver(t, R2, e.tPeak - C.bothFrom, e.tPeak - C.bothTo);
    return now - before >= C.bothRise;
  };
  const both = keep.filter((e) => e.type === 'straight' && (otherRises(e) || list.some((o) => o !== e && o.side !== e.side &&
    o.type === 'straight' && Math.abs(o.tPeak - e.tPeak) < C.comboMin)));
  return keep.filter((e) => !both.includes(e)).sort((p, q) => p.tPeak - q.tPeak);
}

/** Filters for stroke events (the world-based ones — aim, overhead gh — do not apply: depth is the problem). */
function filterStrokeEvents(t, S, evs, kicks) {
  const C = CONFIG.straight, H = CONFIG.hook;
  return evs.filter((p) => {
    if (kneeUp(t, S, p.tPeak)) return false;                  // balance while a knee is up
    if (kicks.some((k) => overlaps(k.tStart, k.tEnd, p.tPeak - H.kickClear, p.tPeak + H.kickClear))) return false;
    // the overhead test (world gh) stays for punches; it must not remove a stroke-confirmed straight (ANALYSIS-9)
    if (p.type === 'punch' && S.gh[p.side][p.iPeak] > C.overheadGh) return false;

    if (!p.returned && kicks.some((k) => p.tPeak >= k.tStart - C.kickHold && p.tPeak <= k.tEnd)) return false;
    return true;
  });
}

/** Fill a stroke event with the fields the rules and metrics read (world values best-effort). */
function decorateStroke(t, S, IA, e) {
  const s = e.side, i = e.iPeak;
  const at = (a) => median([a[i - 1], a[i], a[i + 1]].filter((v) => v !== undefined));
  Object.assign(e, {
    limb: 'arm', src: '2d', speed: e.vpk,
    peak: maxOver(t, S.rawElbow[s], e.tPeak - 0.1, e.tPeak + 0.1).value,
    depth: S.armDepth[s][i], faAz: at(S.faAz[s]), faElev: at(S.faElev[s]), faIn: at(S.faIn[s]),
    imgElbow: maxOver(t, IA.arm[s].elbow, e.tPeak - 0.05, e.tPeak + 0.05).value,
    fsDrop: foreshortened(t, IA, s, e.tPeak).drop,
    inPlane: inPlaneAt(t, IA, s, e.tPeak),
    aim: S.aim[s][i], peakRaise: S.raise[s][i], base: NaN,
  });
  if (e.iEnd < 0) e.iEnd = i;
  return e;
}

/** Image arm length at the apex (max over ± 0.05 s) as a share of the arm's full image length. */
function inPlaneAt(t, IA, side, tp) {
  const A = IA.arm[side];
  return maxOver(t, A.len, tp - 0.05, tp + 0.05).value / A.lenFull;
}

/** Image corroboration for a world-only arm event: a foreshortening pulse of the image arm length. */
function foreshortened(t, IA, side, tp) {
  const C = CONFIG.stroke, Lg = IA.arm[side].len;
  const base = medianOver(t, Lg, tp - C.fsFrom, tp - C.fsTo);
  const mn = maxOver(t, Lg.map((v) => -v), tp - C.fsWin, tp + C.fsWin);
  if (!(base > 0) || mn.index < 0) return { ok: false, drop: NaN };
  const drop = 1 + mn.value / base;               // share lost: 1 − min / base
  const rec = maxOver(t, Lg, t[mn.index], t[mn.index] + C.fsRecover).value;
  return { ok: drop >= C.fsDrop && rec >= C.fsBack * base, drop };
}

/**
 * Round 8: arm strikes. Candidates = elbow peaks (detectStraights) + wrist-speed bursts, merged per arm; each is
 * classified by where the forearm points at the extension moment, not by the elbow reading (a punch thrown at
 * the camera is foreshortened and reads 105–125°).
 */
function detectArms(t, S, drill, kicks) {
  const A = CONFIG.arm, H = CONFIG.hook, n = t.length;
  const out = [];
  for (const side of SIDES) {
    const elbowPeaks = detectStraights(t, S, side);
    const items = elbowPeaks.map((ev) => ({ t: ev.tPeak, ev }));
    const B = S.wburst[side];
    for (let i = 1; i < n - 1; i++) {
      if (B[i] >= H.speedMin && B[i] >= B[i - 1] && !(B[i] < B[i + 1])) items.push({ t: t[i], i });
    }
    items.sort((p, q) => p.t - q.t);
    const clusters = [];
    for (const it of items) {
      const c = clusters[clusters.length - 1];
      if (c && it.t - c[c.length - 1].t <= A.mergeGap && it.t - c[0].t <= A.clusterMax) c.push(it);
      else clusters.push([it]);
    }
    for (const c of clusters) {
      const ev = c.filter((x) => x.ev).map((x) => x.ev).sort((p, q) => q.peak - p.peak)[0];
      const firstB = c.find((x) => !x.ev);
      const tp = ev ? ev.tPeak : firstB.t;
      const t0 = c[0].t, t1 = c[c.length - 1].t;
      const speed = maxOver(t, S.wburst[side], t0 - 0.1, t1 + 0.1).value;
      // extension moment and forearm direction
      const te = maxOver(t, S.rawReach[side], tp + A.teFrom, tp + A.teTo).index;
      if (te < 0) continue;
      if (!ev) {
        // a burst found only by speed that peaks after the arm was already furthest out is the arm coming back,
        // and one inside an elbow-peak punch of the same arm is that punch
        if (t[te] < tp - CONFIG.straight.merge) continue;
        if (elbowPeaks.some((p) => t[te] >= p.tStart && t[te] <= p.tEnd)) continue;
      }
      const at = (s, i) => median([s[i - 1], s[i], s[i + 1]].filter((v) => v !== undefined));
      const faAz = at(S.faAz[side], te), faElev = at(S.faElev[side], te);
      const elbowMax = maxOver(t, S.rawElbow[side], t[te] - A.elbowWin, t[te] + A.elbowWin).value;
      const reachTe = S.rawReach[side][te];
      const reachRise = reachTe - medianOver(t, S.reach[side], tp + H.baseFrom, tp + H.baseTo);
      // Uppercut: forearm rising steeply (spec: faElev > 55°), or rising > upperFold° more steeply than the upper
      // arm (folded upward at the elbow). The second form is not in ANALYSIS-8: at 10 fps an uppercut is sampled
      // mid-rise at 53°, while a jab toward the camera with depth under-read (×0.55) reads 48° — the forearm angle
      // alone cannot separate them; the fold can (uppercut ≥ 90°; a 140° jab foreshortened ×0.55 folds 58°).
      const uaE = at(S.uaElev[side], te);
      const uppercut = faElev > A.uppercutElev ||
        (faElev > A.uppercutElevMin && faElev - uaE > A.upperFold && !(elbowMax >= CONFIG.straight.peakMin));
      const hookTp = firstB ? firstB.t : tp;
      const shape = hookShape(t, S, side, hookTp, drill);
      // Deviation from ANALYSIS-8: a hook's forearm is read at its peak raise (≈ impact), not only at te. te is the
      // moment of maximum reach, which for a hook comes early in the arc, while the forearm still points forward.
      const faAzHook = shape ? at(S.faAz[side], shape.iPeak) : NaN;
      const faInHook = shape ? at(S.faIn[side], shape.iPeak) : NaN;
      const hookish = faAzHook >= A.hookAz;
      // the upper arm must point forward/up at te, as for elbow-peak straights (not in ANALYSIS-8: without it an
      // arm hanging and swinging, forearm pointing down, passed as a foreshortened straight on clip b at 7.0/8.6 s)
      const raised = S.raise[side][te] >= CONFIG.straight.raiseMin;
      // ... and the elbow must open by elbowRise over its baseline (also not in ANALYSIS-8: foreshortened real
      // straights open 32–39°; an arm drifting forward on clip a at 19.6 s, 11°)
      const elbowRise = elbowMax - medianOver(t, S.elbow[side], tp + H.baseFrom, tp + H.baseTo);
      const straightBy = !uppercut && !hookish && ((raised && faAz <= A.straightAz && elbowMax >= A.straightElbow && elbowRise >= A.elbowRise && reachTe >= A.straightReach && reachRise >= A.reachRise) ||
        (!!ev && !(faAz >= A.elbowPeakAz)));
      const hookBy = !uppercut && !straightBy && hookish;
      const clear = (!!ev || speed >= H.speedMin) && ((raised && reachRise >= A.reachRise && elbowRise >= A.elbowRise) || !!shape);
      let type;
      if (drill === 'straight') type = hookBy ? null : (straightBy || clear) ? 'straight' : null;   // hooks not reported
      // drill 'hook' ("every arm swing is a hook", copy.mjs): any hook-shaped swing is a hook, even when the
      // forearm reads forward (an open-elbow hook at 140° has its forearm ~25° from the facing direction)
      else if (drill === 'hook') type = shape && !uppercut ? 'hook' : null;
      else type = straightBy ? 'straight' : hookBy ? 'hook' : clear ? 'punch' : null;
      if (!type) continue;
      const base = { limb: 'arm', side, faAz, faElev, faIn: faInHook, depth: S.armDepth[side][te], speed, fromElbow: !!ev };
      if (type === 'hook') {
        if (!shape) continue;
        const hb = { ...base, faAz: fin(faAzHook) ? faAzHook : faAz, faElev: at(S.faElev[side], shape.iPeak), depth: S.armDepth[side][shape.iPeak] };
        out.push({ ...hb, type, ...shape, tStart: t[shape.iStart], tPeak: t[shape.iPeak], tEnd: t[shape.iEnd] });
      } else if (type === 'straight' && ev) {
        out.push({ ...ev, ...base, type, peak: Math.max(ev.peak, fin(elbowMax) ? elbowMax : -Infinity) });
      } else {
        out.push({ ...base, type, ...reachTiming(t, S, side, te, tp), peak: elbowMax, depth: S.armDepth[side][te] });
      }
    }
  }
  return filterArms(t, S, out, kicks);
}

/** Filters for all arm strikes: direction, both arms at once, overhead, knee up, around kicks. */
function filterArms(t, S, cands, kicks) {
  const C = CONFIG.straight, H = CONFIG.hook;
  const notHook = cands.filter((p) => p.type !== 'hook');
  const both = notHook.filter((p) => notHook.some((q) => q.side !== p.side && Math.abs(q.tPeak - p.tPeak) <= C.bothArms));
  const kept = cands.filter((p) => {
    if (kneeUp(t, S, p.tPeak)) return false;                  // balance while a knee is up
    if (p.type === 'hook') {
      if (kicks.some((k) => overlaps(k.tStart, k.tEnd, p.tPeak - H.kickClear, p.tPeak + H.kickClear))) return false;
      // median aim (not min, see ANALYSIS-2 deviations)
      p.aim = statOver(t, S.aim[p.side], p.tPeak + H.aimFrom, p.tPeak + H.aimTo, median);
      // the aim test (shoulder → fist within 45° of the face) is there to drop arms flung out sideways; a hook
      // whose forearm clearly points across the body (faIn ≥ hookInward) is kept even when the aim reads wide,
      // as it does when the depth is under-read (synthetic depthScale 0.55: lead hooks read aim 57–58°)
      return !(p.aim > H.aimMax) || p.faIn >= CONFIG.arm.hookInward;
    }
    if (both.includes(p)) return false;
    if (S.gh[p.side][p.iPeak] > C.overheadGh) return false;   // arm raised overhead
    p.aim = statOver(t, S.aim[p.side], p.tPeak - C.aimWin, p.tPeak + C.aimWin, median);
    if (p.aim > C.aimMax) return false;   // NaN (no face) passes
    // An unreturned arm whose extension peaks during a kick (or just before it) is held out for balance.
    if (!p.returned && kicks.some((k) => p.tPeak >= k.tStart - C.kickHold && p.tPeak <= k.tEnd)) return false;
    // a strike found only by speed (no elbow peak) right around a kick is the arms swinging for balance
    if (!p.fromElbow && kicks.some((k) => overlaps(k.tStart, k.tEnd, p.tPeak - H.kickClear, p.tPeak + H.kickClear))) return false;
    return true;
  });
  // one strike per arm per hook.minGap (the out and back of one punch can form two clusters)
  kept.sort((p, q) => (q.fromElbow - p.fromElbow) || (q.speed - p.speed));
  const res = [];
  for (const c of kept) if (!res.some((k) => k.side === c.side && Math.abs(k.tPeak - c.tPeak) < H.minGap)) res.push(c);
  return res.sort((p, q) => p.tPeak - q.tPeak);
}

// ---------------------------------------------------------------- rules per strike

function judgeArm(ev, t, S, kind) {
  const R = CONFIG.rules, s = ev.side, o = OTHER[s];
  const faults = [], judged = [];
  const m = ev.metrics;
  const fault = (rule, value, target, joints) => faults.push({ rule, value: r3(value), target, joints });

  // guard_other
  {
    const t0 = ev.tStart, t1 = ev.tPeak + R.guardOtherAfter;
    if (windowOK(t, S.gh[o], t0, t1)) {
      judged.push('guard_other');
      const v = minOver(t, S.gh[o], t0, t1);
      m.otherGuardMin = r3(v);
      if (v < R.guardOtherMin) fault('guard_other', v, R.guardOtherMin, [J.wrist[o], J.elbow[o]]);
    }
  }
  // return_low
  let returnLow = false;
  {
    // window ends early when the next strike starts: what the hand does then belongs to that strike (guard_other)
    const t0 = ev.tPeak, t1 = Math.min(ev.tPeak + R.returnLowWin, ev.nextStart);
    if (windowOK(t, S.gh[s], t0, t1)) {
      judged.push('return_low');
      const v = minOver(t, S.gh[s], t0, t1);
      m.returnGuardMin = r3(v);
      if (v < R.returnLowMin) { returnLow = true; fault('return_low', v, R.returnLowMin, [J.wrist[s], J.elbow[s]]); }
    }
  }
  if (kind === 'jab' || kind === 'cross') {
    // return_slow (suppressed in the report when return_low fired, but still counted as judged)
    if (ev.returnKnown) {
      const back = ev.tEnd - ev.tPeak, out = ev.tPeak - ev.tStart;
      const limit = Math.max(R.returnSlowMin, R.returnSlowFactor * out);
      judged.push('return_slow');
      if (back > limit && !returnLow) fault('return_slow', back, r3(limit), [J.wrist[s]]);
    }
    // extension: not judged when the arm points at the camera (foreshortened elbow reads low)
    // round 10: and only when the image shows the arm in the image plane at the apex (pointing at the lens, both
    // the world and the image elbow under-read: user2 clip A jabs read 0.70–0.85 TL against 0.86–0.99 at 45°)
    if (!(ev.depth >= CONFIG.arm.depthMax) && !(ev.inPlane < CONFIG.stroke.inPlane)) {
      judged.push('extension');
      // round 9: a fault only when the image agrees the arm stayed bent (world elbows read 105–144° on crosses
      // whose image angle is 150–176° when the camera is low and tilted)
      if (ev.peakElbow < R.extensionMin && !(ev.imgElbow >= CONFIG.stroke.imgElbowMax)) {
        fault('extension', ev.peakElbow, R.extensionMin, [J.elbow[s]]);
      }
    }
    // rotation (cross)
    if (kind === 'cross') {
      const a = S.shYaw[ev.iStart], b = S.shYaw[ev.iPeak];
      if (fin(a) && fin(b)) {
        const d = Math.abs(b - a);
        m.shoulderTurn = r1(d);
        judged.push('rotation');
        if (d < R.rotationMin) fault('rotation', d, R.rotationMin, [J.shoulder.L, J.shoulder.R, J.hip.L, J.hip.R]);
      }
    }
  } else if (kind === 'hook') {
    const raise = S.raise[s][ev.iPeak], elbow = S.elbow[s][ev.iPeak];
    if (fin(raise)) {
      judged.push('hook_elbow');
      if (raise < R.hookRaiseMin) fault('hook_elbow', raise, R.hookRaiseMin, [J.elbow[s], J.shoulder[s]]);
    }
    if (fin(elbow) && !(ev.depth >= CONFIG.arm.depthMax)) {
      judged.push('hook_angle');
      if (elbow > R.hookElbowMax) fault('hook_angle', elbow, R.hookElbowMax, [J.elbow[s]]);
    }
  }
  return { faults, judged };
}

function judgeKick(ev, t, S, kind) {
  const R = CONFIG.rules, s = ev.side, o = OTHER[s];
  const faults = [], judged = [];
  const m = ev.metrics;
  const fault = (rule, value, target, joints) => faults.push({ rule, value: r3(value), target, joints });

  if (kind === 'spin_kick') {
    // spin_arms: time with BOTH arms flung out during the turn
    const K = CONFIG.kick, [a, b] = range(t, ev.tStart, ev.tEnd);
    let out = 0, usable = 0, n = 0;
    for (let i = a; i <= b; i++) {
      const dt = i < b ? Math.min(t[i + 1] - t[i], CONFIG.maxGap) : 0;
      const rl = S.reach.L[i], rr = S.reach.R[i];
      n++;
      if (fin(rl) && fin(rr)) usable++;
      if (rl > K.spinReach && rr > K.spinReach) out += dt;
    }
    m.armsOut = r3(out);
    if (n > 0 && usable / n > 0.5) {
      judged.push('spin_arms');
      if (out >= K.spinArmsMax) {
        fault('spin_arms', out, K.spinArmsMax, [J.wrist.L, J.wrist.R, J.elbow.L, J.elbow.R]);
      }
    }
  }
  // guard_kick: opposite hand (support-leg side); for front kicks also the same-side hand
  if (kind !== 'spin_kick' && windowOK(t, S.gh[o], ev.tStart, ev.tEnd)) {
    judged.push('guard_kick');
    const vo = minOver(t, S.gh[o], ev.tStart, ev.tEnd);
    m.oppositeGuardMin = r3(vo);
    let vs = NaN;
    if (kind === 'front_kick' && windowOK(t, S.gh[s], ev.tStart, ev.tEnd)) {
      vs = minOver(t, S.gh[s], ev.tStart, ev.tEnd);
      m.sameGuardMin = r3(vs);
    }
    const dropO = vo < R.guardKickMin, dropS = vs < R.guardKickSameMin;
    if (dropO || dropS) {
      const joints = [];
      if (dropO) joints.push(J.wrist[o]);
      if (dropS) joints.push(J.wrist[s]);
      fault('guard_kick', dropO ? vo : vs, dropO ? R.guardKickMin : R.guardKickSameMin, joints);
    }
  }
  const tp = ev.tPeak;
  if (kind === 'front_kick' || kind === 'round_kick' || kind === 'spin_kick') {
    const kw = CONFIG.kick.kneeWin;
    if (windowOK(t, S.knee[s], tp - kw, tp + kw)) {
      judged.push('kick_extension');
      const lim = kind === 'front_kick' ? R.kickExtFront : R.kickExtRound;
      if (ev.kneeMax < lim) fault('kick_extension', ev.kneeMax, lim, [J.knee[s]]);
    }
  }
  if (kind === 'front_kick' || kind === 'round_kick') {
    const lean = S.lean[ev.iPeak];
    if (fin(lean) && (ev.level === 'low' || ev.level === 'mid')) {
      judged.push('lean');
      const lim = kind === 'front_kick' ? R.leanFront : R.leanRound;
      if (lean > lim) fault('lean', lean, lim, [J.shoulder.L, J.shoulder.R]);
    }
  }
  if (kind === 'front_kick' && (ev.level === 'mid' || ev.level === 'high')) {
    // Chamber height = highest thigh while the knee is still folded. (ANALYSIS.md takes the max over [tStart, tPeak],
    // but at the peak of a mid kick the extended leg is horizontal, so the thigh is level with or without a chamber.)
    if (windowOK(t, S.kneeLift[s], ev.tStart, tp) && windowOK(t, S.knee[s], ev.tStart, tp)) {
      judged.push('chamber');
      const [a, b] = range(t, ev.tStart, tp);
      let v = -Infinity;
      for (let i = a; i <= b; i++) if (S.knee[s][i] <= R.chamberKnee && S.kneeLift[s][i] > v) v = S.kneeLift[s][i];
      if (v === -Infinity) v = R.chamberNever;
      m.kneeLiftMax = r3(v);
      if (v < R.chamberMin) fault('chamber', v, R.chamberMin, [J.knee[s], J.hip[s]]);
    }
  }
  if (kind === 'round_kick' && fin(ev.turnover)) {
    judged.push('hip_turn');
    if (ev.turnover < R.turnoverMin) fault('hip_turn', ev.turnover, R.turnoverMin, [J.hip.L, J.hip.R, J.knee[s]]);
  }
  {
    const w = R.supportKneeWin;
    if (windowOK(t, S.knee[o], tp - w, tp + w)) {
      const v = medianOver(t, S.knee[o], tp - w, tp + w);
      m.supportKnee = r1(v);
      judged.push('support_knee');
      if (v > R.supportKneeMax) fault('support_knee', v, R.supportKneeMax, [J.knee[o]]);
    }
  }
  if (ev.returnKnown) {
    judged.push('return_kick');
    const v = ev.tEnd - tp;
    if (v > R.returnKickMax) fault('return_kick', v, R.returnKickMax, [J.ankle[s]]);
  }
  return { faults, judged };
}

// ---------------------------------------------------------------- round level

/** Union of intervals, sorted and merged. */
function union(iv) {
  const a = iv.filter((x) => x[1] > x[0]).sort((p, q) => p[0] - q[0]);
  const out = [];
  for (const x of a) {
    const l = out[out.length - 1];
    if (l && x[0] <= l[1]) l[1] = Math.max(l[1], x[1]);
    else out.push([x[0], x[1]]);
  }
  return out;
}
const inAny = (iv, x) => iv.some((r) => x >= r[0] && x <= r[1]);

/** Time weight of each frame: half the (capped) gap to each neighbour. */
function frameWeights(t) {
  const n = t.length, w = new Float64Array(n), g = CONFIG.maxGap;
  for (let i = 0; i < n; i++) {
    const a = i > 0 ? Math.min(t[i] - t[i - 1], g) : 0;
    const b = i < n - 1 ? Math.min(t[i + 1] - t[i], g) : 0;
    w[i] = (a + b) / 2;
  }
  return w;
}

// ---------------------------------------------------------------- main

function emptyResult(drill) {
  return {
    meta: {
      duration: 0, frames: 0, fps: 0, coverage: 0, stance: 'orthodox', stanceSource: 'default',
      leadSide: 'L', legsVisible: false, drill, warnings: [],
      lines: { guardDown: CONFIG.round.guardDownGh, armsOut: CONFIG.kick.spinReach },
    },
    events: [],
    guard: { activeSeconds: 0, lead: { downPct: 0 }, rear: { downPct: 0 } },
    stance: { samples: 0, widthMedian: 0, narrowPct: 0, widePct: 0, kneesLockedPct: 0 },
    rules: {},
    fixes: [],
    summary: { strikes: 0, clean: 0, cleanPct: 0, byKind: {} },
    series: emptySeries(0),
  };
}

/** Per-frame series for the UI, NaN-filled, n entries (index-aligned with the caller's frames). */
function emptySeries(n) {
  const F = () => new Float64Array(n).fill(NaN);
  return {
    t: F(), gh: { L: F(), R: F() }, reach: { L: F(), R: F() }, elbow: { L: F(), R: F() }, knee: { L: F(), R: F() },
    lean: F(), shYaw: F(), FU: NaN,
  };
}

/** Fill the UI series from the smoothed series the rules use, mapped back to the caller's frame indices. */
function buildSeries(frames, fr, D) {
  const n = Array.isArray(frames) ? frames.length : 0;
  const out = emptySeries(n);
  for (let i = 0; i < n; i++) {
    const f = frames[i];
    out.t[i] = f && typeof f === 'object' ? Number(f.t) : NaN;
  }
  if (!D) return out;
  const S = D.S;
  out.FU = fin(D.FU) ? D.FU : NaN;
  for (let k = 0; k < fr.length; k++) {
    const i = fr[k].idx;
    for (const s of SIDES) {
      out.gh[s][i] = S.gh[s][k];
      out.reach[s][i] = S.reach[s][k];
      out.elbow[s][i] = S.elbow[s][k];
      out.knee[s][i] = S.knee[s][k];
    }
    out.lean[i] = S.lean[k];
    out.shYaw[i] = S.shYaw[k];
  }
  return out;
}

/**
 * @param frames  frame[] ({ t, lm, w }, see CONTRACT.md)
 * @param opts    { drill, stance, aspect }
 */
export function analyze(frames, opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const drill = ['free', 'straight', 'hook', 'front_kick', 'round_kick'].includes(o.drill) ? o.drill : 'free';
  const stanceOpt = ['auto', 'orthodox', 'southpaw'].includes(o.stance) ? o.stance : 'auto';
  try {
    return run(frames, drill, stanceOpt, fin(o.aspect) && o.aspect > 0 ? o.aspect : CONFIG.stroke.defaultAspect);
  } catch (err) {
    // Never throw: an internal failure reports as "nothing found" on whatever we know.
    const res = emptyResult(drill);
    res.meta.warnings.push('no_strikes');
    try { res.series = buildSeries(frames, [], null); } catch { /* keep the empty series */ }
    return res;
  }
}

function run(frames, drill, stanceOpt, aspect) {
  const res = emptyResult(drill);
  const warnings = res.meta.warnings;
  const fr = cleanFrames(frames);
  const n = fr.length;
  const t = Float64Array.from(fr, (f) => f.t);

  // ---- meta
  const duration = n > 1 ? t[n - 1] - t[0] : 0;
  const dts = [];
  let covered = 0;
  for (let i = 1; i < n; i++) {
    const d = t[i] - t[i - 1];
    dts.push(d);
    if (d <= CONFIG.maxGap) covered += d;
  }
  const mdt = median(dts);
  const fps = mdt > 0 ? 1 / mdt : 0;
  const coverage = duration > 0 ? covered / duration : 0;
  Object.assign(res.meta, { duration: r3(duration), frames: n, fps: r1(fps), coverage: r3(coverage) });
  if (duration < CONFIG.warn.shortClip) warnings.push('short_clip');
  if (coverage < CONFIG.warn.lowCoverage) warnings.push('low_coverage');
  if (n >= 2 && fps < CONFIG.warn.lowFps) warnings.push('low_fps');

  const pts = extractPoints(fr);
  let bothAnkles = 0;
  for (let i = 0; i < n; i++) if (pts[27][3 * i] === pts[27][3 * i] && pts[28][3 * i] === pts[28][3 * i]) bothAnkles++;
  const legsVisible = n > 0 && bothAnkles / n >= CONFIG.warn.legsVisible;
  res.meta.legsVisible = legsVisible;
  if (n > 0 && !legsVisible) warnings.push('legs_hidden');

  let D = null;
  const finish = () => {
    if (!res.events.length && duration >= CONFIG.warn.shortClip) warnings.push('no_strikes');
    res.series = buildSeries(frames, fr, D);
    return res;
  };
  if (n < 3) {
    if (stanceOpt !== 'auto') {
      res.meta.stance = stanceOpt;
      res.meta.stanceSource = 'manual';
      res.meta.leadSide = stanceOpt === 'southpaw' ? 'R' : 'L';
    }
    return finish();
  }

  D = derive(fr, t, pts);
  const S = D.S;

  // ---- stance / lead side (raw lift, before smoothing, is fine here)
  const rawLiftL = new Float64Array(n).fill(NaN);
  for (let i = 0; i < n; i++) {
    const aL = D.P(27, i), aR = D.P(28, i);
    if (aL && aR) rawLiftL[i] = (aR[1] - aL[1]) / D.LL;
  }
  const st = detectStance(n, D.P, rawLiftL, { stance: stanceOpt }, warnings);
  const leadSide = st.stance === 'southpaw' ? 'R' : 'L';
  Object.assign(res.meta, { stance: st.stance, stanceSource: st.source, leadSide });

  // ---- detection
  // Image arm data first: it also tells when he is walking to or from the phone (no events peak there).
  const IA = imageArms(t, imagePoints(fr, aspect));
  const kicks = legsVisible ? detectKicks(t, S, D).filter((k) => !IA.unsteady[k.iPeak]) : [];
  // Arm strikes: image strokes first; the world-landmark detector only for what the image cannot show
  // (a straight thrown straight at the camera), and only when the image corroborates it.
  const strokeEvs = filterStrokeEvents(t, S, strokeArms(t, IA, drill), kicks).map((e) => decorateStroke(t, S, IA, e));
  const worldEvs = detectArms(t, S, drill, kicks).filter((e) => {
    if (strokeEvs.some((x) => Math.abs(x.tPeak - e.tPeak) <= CONFIG.stroke.worldClear)) return false;
    if ((IA.candidates || []).some((x) => Math.abs(x - e.tPeak) <= CONFIG.stroke.worldClear)) return false;
    const L = IA.arm[e.side].len, [a, b] = range(t, e.tPeak - CONFIG.stroke.fsFrom, e.tPeak + CONFIG.stroke.fsRecover);
    let seen = 0;
    for (let i = a; i <= b; i++) if (fin(L[i])) seen++;
    if (seen < 3) return true;      // no image of this arm here: nothing to corroborate with, keep the world event
    const fs = foreshortened(t, IA, e.side, e.tPeak);
    e.fsDrop = fs.drop;
    if (fs.ok) return true;
    // or the image reach of that arm rises (the wrist moves away from its shoulder), or the image shows this arm
    // making a stroke at that time that was not read as a strike by itself
    const C = CONFIG.stroke, R2 = IA.arm[e.side].r;
    const lo = minOver(t, R2, e.tPeak - C.corrBefore, e.tPeak), hi = maxOver(t, R2, e.tPeak - 0.1, e.tPeak + C.corrAfter).value;
    e.imgReachRise = hi - lo;
    if (hi - lo >= C.corrReach) return true;
    if (e.type === 'hook') {
      // a hook moves the wrist a long way around the shoulder; in the image that can split into short strokes,
      // so a world hook is corroborated by the wrist's total image path around its tPeak
      const A = IA.arm[e.side], [a, b] = range(t, e.tPeak - C.corrWin, e.tPeak + C.corrAfter);
      let path = 0;
      for (let i = a + 1; i <= b; i++) { const d = Math.hypot(A.qx[i] - A.qx[i - 1], A.qy[i] - A.qy[i - 1]); if (fin(d)) path += d; }
      e.imgPath = path;
      if (path >= C.corrPath) return true;
    }
    // (for a hook, whose wrist circles the shoulder, any direction; for a straight, away from the shoulder)
    return (IA.strokes?.[e.side] || []).some((k) => !k.used && k.L >= C.corrL && (e.type === 'hook' || k.rho >= C.corrRho) &&
      k.t1 >= e.tPeak - C.corrWin && k.t0 <= e.tPeak + C.corrWin);
  });
  for (const e of worldEvs) {
    e.src = '3d';
    e.imgElbow = maxOver(t, IA.arm[e.side].elbow, e.tPeak - 0.05, e.tPeak + 0.05).value;
    e.inPlane = inPlaneAt(t, IA, e.side, e.tPeak);
  }
  // Live mode calls analyze() on a sliding window and announces an event once it ends; it never withdraws one.
  // So an event a later frame could still remove is withheld: a world-only arm event until its tPeak is more than
  // worldClear (+ margin) before the last frame and after the first (a stroke event inside ± worldClear, cut off
  // at either end of a sliding window, would remove it: clip A 17.40 s in the window from 16.57 s), and no
  // event in the first rateHalf of the input (steadiness cannot be judged yet: the walk-in).
  const LW = CONFIG.stroke, tLast = t[n - 1];
  const settled = (e) => e.tPeak >= t[0] + LW.rateHalf &&
    (e.src !== '3d' || (e.tPeak <= tLast - LW.worldClear - LW.settleMargin && e.tPeak >= t[0] + LW.settleStart));
  // An arm flung to start a spin is not a strike: drop an arm event while the shoulders turn on past what a
  // strike reaches (≥ spinTurn° from their yaw spinBefore s before the peak, up to spinAfter s after it), and
  // withhold it while the last frames are still turning fast beyond strike range (live: the kick is not known yet).
  // Measured: strikes turn 41–99° and come back; spin starts reach 140–298° within 0.2–0.5 s.
  const turning = (e) => {
    const Y = S.shYaw, [a] = range(t, e.tPeak - LW.spinBefore, e.tPeak);
    if (!fin(Y[a])) return false;
    const y0 = Y[a], [, b] = range(t, e.tPeak - LW.spinBefore, e.tPeak + LW.spinAfter);
    let mx = 0;
    for (let i = a; i <= b; i++) if (fin(Y[i])) mx = Math.max(mx, Math.abs(Y[i] - y0));
    if (mx >= LW.spinTurn) return true;
    if (tLast >= e.tPeak + LW.spinAfter) return false;
    // still open: the last frames turning fast and already beyond strike range
    const [c] = range(t, tLast - LW.spinRateWin, tLast);
    const yN = Y[n - 1], yC = Y[c];
    if (!fin(yN) || !fin(yC) || t[n - 1] - t[c] < 1e-3) return false;
    const rate = (Math.abs(yN - y0) - Math.abs(yC - y0)) / (t[n - 1] - t[c]);
    return Math.abs(yN - y0) >= LW.spinOpenTurn && rate >= LW.spinOpenRate;
  };
  const arms = [...strokeEvs, ...worldEvs].filter((e) => !IA.unsteady[e.iPeak] && settled(e) && !turning(e))
    .sort((p, q) => p.tPeak - q.tPeak);

  // An arm strike inside one's own spinning kick is the arms flying in the turn (no spinning backfist here).
  const KC = CONFIG.kick;
  const spins = kicks.filter((k) => k.spin).map((k) => [Math.min(k.tStart, t[k.spin.iTurn]) - KC.spinArmBefore, k.tEnd + KC.spinArmAfter]);
  const notInSpin = (e) => !spins.some(([a, b]) => e.tPeak >= a && e.tPeak <= b);

  // ---- classify
  const raw = [...arms.filter(notInSpin), ...kicks].sort((a, b) => a.tPeak - b.tPeak);
  const stats = {};
  const stat = (rule) => (stats[rule] ||= { applicable: 0, violations: 0, values: [], eventIds: [] });
  raw.forEach((ev) => {
    ev.nextStart = Math.min(Infinity, ...raw.filter((o) => o !== ev && o.tStart > ev.tPeak).map((o) => o.tStart));
  });
  raw.forEach((ev, k) => {
    const id = k + 1;
    const lead = ev.side === leadSide;
    let kind, out;
    ev.metrics = {};
    if (ev.type === 'straight') {
      kind = lead ? 'jab' : 'cross';
      const CS = CONFIG.straight;
      ev.peakElbow = Math.max(ev.peak, maxOver(t, S.rawElbow[ev.side], ev.tPeak + CS.peakFrom, ev.tPeak + CS.peakTo).value || 0);
      Object.assign(ev.metrics, {
        elbow: r1(ev.peakElbow), raise: r1(S.raise[ev.side][ev.iPeak]), reach: r3(S.reach[ev.side][ev.iPeak]),
        out: r3(ev.tPeak - ev.tStart), back: r3(ev.tEnd - ev.tPeak), returned: ev.returned, aim: r1(ev.aim),
        faAz: r1(ev.faAz), faElev: r1(ev.faElev), depth: r3(ev.depth),
      });
      out = judgeArm(ev, t, S, kind);
    } else if (ev.type === 'hook') {
      kind = 'hook';
      Object.assign(ev.metrics, {
        speed: r1(ev.speed), aim: r1(ev.aim), raise: r1(ev.peakRaise), raiseBase: r1(ev.base), elbow: r1(S.elbow[ev.side][ev.iPeak]),
        faAz: r1(ev.faAz), faElev: r1(ev.faElev), depth: r3(ev.depth),
      });
      out = judgeArm(ev, t, S, kind);
    } else if (ev.type === 'punch') {
      // neither clearly straight nor hook: judged only on guard_other and return_low
      kind = 'punch';
      Object.assign(ev.metrics, {
        speed: r1(ev.speed), aim: r1(ev.aim), elbow: r1(ev.peak), reach: r3(S.rawReach[ev.side][ev.iPeak]),
        faAz: r1(ev.faAz), faElev: r1(ev.faElev), depth: r3(ev.depth),
        out: r3(ev.tPeak - ev.tStart), back: r3(ev.tEnd - ev.tPeak), returned: ev.returned,
      });
      out = judgeArm(ev, t, S, kind);
    } else {
      const a = S.hipYaw[ev.iStart], b = S.hipYaw[ev.iPeak];
      ev.hipTurn = fin(a) && fin(b) ? Math.abs(b - a) : NaN;
      const C = CONFIG.kick;
      if (ev.spin) {
        // the whole turn belongs to the kick (replay and guard exclusion)
        ev.iStart = ev.spin.iTurn;
        ev.tStart = t[ev.iStart];
        kind = 'spin_kick';
      } else if (drill === 'front_kick') kind = 'front_kick';
      else if (drill === 'round_kick') kind = 'round_kick';
      else if (!fin(ev.turnover)) kind = 'kick';
      else kind = ev.turnover >= C.turnoverRound ? 'round_kick' : ev.turnover <= C.turnoverFront ? 'front_kick' : 'kick';
      ev.level = ev.h < C.lowFrac * D.LL ? 'low' : ev.h < D.LL + C.midTorso * D.TL ? 'mid' : 'high';
      Object.assign(ev.metrics, {
        lift: r3(ev.lift), height: r3(ev.h), hipTurn: r1(ev.hipTurn), turnover: r1(ev.turnover), knee: r1(ev.kneeMax),
        lean: r1(S.lean[ev.iPeak]), out: r3(ev.tPeak - ev.tStart), back: r3(ev.tEnd - ev.tPeak), returned: ev.returned,
      });
      if (ev.spin) {
        delete ev.metrics.turnover;
        Object.assign(ev.metrics, { spinDeg: r1(ev.spin.deg), spinTime: r3(ev.tPeak - ev.tStart) });
      }
      out = judgeKick(ev, t, S, kind);
    }
    if (ev.limb === 'arm') {
      // round 9: where the event came from and the stroke numbers behind it
      const m = ev.metrics;
      m.src = ev.src || '3d';
      if (ev.src === '2d') Object.assign(m, { rhoOut: r3(ev.rhoOut), rhoBack: r3(ev.rhoBack), strokeL: r3(ev.L), vpk: r1(ev.vpk), outDir: r1(ev.outDir), outSide: r3(ev.outSide), outEndX: r3(ev.outEndX), outStartX: r3(ev.outStartX) });
      if (fin(ev.imgElbow)) m.imgElbow = r1(ev.imgElbow);
      if (fin(ev.fsDrop)) m.fsDrop = r3(ev.fsDrop);
    }
    for (const r of out.judged) stat(r).applicable++;
    for (const f of out.faults) {
      const s = stat(f.rule);
      s.violations++;
      s.values.push(f.value);
      s.eventIds.push(id);
    }
    const e = {
      id, kind, limb: ev.limb, side: ev.side, lead,
      ...(ev.limb === 'leg' ? { level: ev.level } : {}),
      tStart: r3(ev.tStart), tPeak: r3(ev.tPeak), tEnd: r3(ev.tEnd),
      metrics: ev.metrics, faults: out.faults, clean: out.faults.length === 0,
    };
    res.events.push(e);
    ev.kind = kind;
  });

  // ---- round level: active time
  const RC = CONFIG.round;
  const t0 = t[0], tN = t[n - 1];
  const active = union(raw.map((ev) => [Math.max(t0, ev.tPeak - RC.activePad), Math.min(tN, ev.tPeak + RC.activePad)]));
  const wts = frameWeights(t);
  // walking to or from the phone is not active time (and counts toward neither guard nor stance)
  let walking = 0;
  for (let i = 0; i < n; i++) if (IA.unsteady[i] && inAny(active, t[i])) walking += wts[i];
  const activeSeconds = Math.max(0, active.reduce((a, r) => a + r[1] - r[0], 0) - walking);
  res.guard.activeSeconds = r3(activeSeconds);
  const kickWin = raw.filter((e) => e.limb === 'leg');
  const roundVals = {};

  // guard between strikes
  for (const s of SIDES) {
    const excl = raw
      .filter((e) => e.limb === 'leg' || e.side === s)
      .map((e) => [e.tStart - RC.armBefore, e.tEnd + RC.armAfter]);
    let tot = 0, down = 0;
    for (let i = 0; i < n; i++) {
      if (IA.unsteady[i] || !inAny(active, t[i]) || inAny(excl, t[i]) || !fin(S.gh[s][i])) continue;
      tot += wts[i];
      if (S.gh[s][i] < RC.guardDownGh) down += wts[i];
    }
    const pct = tot > 0 ? (100 * down) / tot : 0;
    const which = s === leadSide ? 'lead' : 'rear';
    res.guard[which].downPct = r1(pct);
    if (tot >= RC.guardMinSeconds) roundVals[`idle_guard_${which}`] = { value: pct, violated: pct > RC.guardDownPct };
  }

  // stance
  if (legsVisible) {
    const excl = kickWin.map((e) => [e.tStart - RC.stanceKickPad, e.tEnd + RC.stanceKickPad]);
    let tot = 0, narrow = 0, wide = 0, kTot = 0, locked = 0, samples = 0;
    const widths = [];
    for (let i = 0; i < n; i++) {
      const w = S.stanceW[i];
      if (IA.unsteady[i] || !inAny(active, t[i]) || inAny(excl, t[i]) || !fin(w)) continue;
      samples++;
      widths.push(w);
      tot += wts[i];
      if (w < RC.narrowW) narrow += wts[i];
      if (w > RC.wideW) wide += wts[i];
      const kl = S.knee.L[i], kr = S.knee.R[i];
      if (fin(kl) && fin(kr)) {
        kTot += wts[i];
        if (kl > RC.kneeLocked && kr > RC.kneeLocked) locked += wts[i];
      }
    }
    const pc = (a, b) => (b > 0 ? (100 * a) / b : 0);
    res.stance = {
      samples, widthMedian: r3(median(widths)) || 0,
      narrowPct: r1(pc(narrow, tot)), widePct: r1(pc(wide, tot)), kneesLockedPct: r1(pc(locked, kTot)),
    };
    if (tot >= RC.stanceMinSeconds) {
      roundVals.stance_narrow = { value: pc(narrow, tot), violated: pc(narrow, tot) > RC.narrowPct };
      roundVals.stance_wide = { value: pc(wide, tot), violated: pc(wide, tot) > RC.widePct };
    }
    if (kTot >= RC.stanceMinSeconds) {
      roundVals.knees_locked = { value: pc(locked, kTot), violated: pc(locked, kTot) > RC.lockedPct };
    }
  }

  // ---- rules table
  const weight = (r) => (RULES[r] && fin(RULES[r].weight) ? RULES[r].weight : 1);
  for (const [rule, s] of Object.entries(stats)) {
    if (s.applicable > 0) {
      res.rules[rule] = { applicable: s.applicable, violations: s.violations, rate: r3(s.violations / s.applicable), weight: weight(rule) };
    }
  }
  for (const [rule, rv] of Object.entries(roundVals)) {
    res.rules[rule] = { applicable: 1, violations: rv.violated ? 1 : 0, rate: rv.violated ? 1 : 0, weight: weight(rule) };
  }

  // ---- fixes
  const FX = CONFIG.fixes, cands = [];
  for (const [rule, s] of Object.entries(stats)) {
    if (!(s.applicable > 0) || !s.violations) continue;
    const rate = s.violations / s.applicable;
    if (!(s.violations >= 2 || s.applicable <= 3) || rate < FX.minRate) continue;
    cands.push({
      score: weight(rule) * rate * Math.min(1, s.applicable / FX.fullAt), w: weight(rule),
      fix: { rule, violations: s.violations, applicable: s.applicable, rate: r3(rate), value: r3(median(s.values)), eventIds: s.eventIds.slice() },
    });
  }
  for (const [rule, rv] of Object.entries(roundVals)) {
    if (!rv.violated) continue;
    cands.push({
      score: weight(rule) * (rv.value / 100) * FX.roundFactor, w: weight(rule),
      fix: { rule, violations: 1, applicable: 1, rate: 1, value: r1(rv.value), eventIds: [] },
    });
  }
  cands.sort((a, b) => b.score - a.score || b.w - a.w || b.fix.violations - a.fix.violations);
  res.fixes = cands.slice(0, FX.max).map((c) => c.fix);

  // ---- summary
  const clean = res.events.filter((e) => e.clean).length;
  const byKind = {};
  for (const e of res.events) {
    const b = (byKind[e.kind] ||= { n: 0, clean: 0 });
    b.n++;
    if (e.clean) b.clean++;
  }
  res.summary = {
    strikes: res.events.length, clean,
    cleanPct: res.events.length ? Math.round((100 * clean) / res.events.length) : 0, byKind,
  };
  return finish();
}
