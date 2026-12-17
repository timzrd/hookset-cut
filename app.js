// The cut page: YouTube's own player on top, a timeline that slides under a fixed playhead, parts / texts / notes.
// Everything stays in this browser (localStorage); "Send to PC" hands a small text file to the share sheet.
import * as C from './core.mjs';

const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const PPS_MIN = 1.5;
const PPS_MAX = 500;

// ---------------------------------------------------------------- saved cuts
const KEY = 'hookset-cut';
const load = () => {
  try {
    return JSON.parse(localStorage.getItem(KEY)) || [];
  } catch {
    return [];
  }
};
let all = load();
let saveT = 0;
const store = () => {
  clearTimeout(saveT);
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    say('Storage is full, delete old cuts');
  }
};
const keep = () => {
  if (!cut) return;
  cut = { ...cut, at: Math.round(S.t), pps: S.pps };
  all = [cut, ...all.filter((c) => c.id !== cut.id)];
  clearTimeout(saveT);
  saveT = setTimeout(store, 250);
};
addEventListener('pagehide', () => (keep(), store()));
document.addEventListener('visibilitychange', () => document.hidden && (keep(), store()));

// ---------------------------------------------------------------- state
let cut = null;
let undo = [];
let redo = [];
/** t = where the playhead is (ms), pend = a start without its end, sel = picked item, run = index of the part while the cut plays */
const S = { t: 0, pps: 24, sel: null, pend: null, run: null, drag: null, view: null };

let msgT = 0;
function say(text, ms = 2600) {
  $('msg').textContent = text;
  clearTimeout(msgT);
  if (text) msgT = setTimeout(() => ($('msg').textContent = ''), ms);
}
function change(next) {
  if (next === cut) return;
  undo.push(cut);
  if (undo.length > 200) undo.shift();
  redo = [];
  cut = { ...next, updated: Date.now(), sent: 0 };
  keep();
  render();
}
function step(from, to) {
  if (!from.length) return;
  to.push(cut);
  cut = { ...from.pop(), title: cut.title, channel: cut.channel, dur: cut.dur };
  if (![...cut.parts, ...cut.texts, ...cut.notes].some((x) => x.id === S.sel)) S.sel = null;
  S.pend = null;
  keep();
  render();
}

// ---------------------------------------------------------------- the YouTube player
let yt = null;
let ready = false;
let started = false; // it has played once (before that a seek would start it, and iPads want a tap on the picture)
let want = null; // { ms, at } a jump the player hasn't confirmed yet
let base = { g: -1, at: 0 };
let lastSeek = 0;
let seekT = 0;
let adAt = -1e9; // when an ad was last seen running
let adSeen = false;
const inAd = () => performance.now() - adAt < 1200;
const api = new Promise((ok) => {
  window.onYouTubeIframeAPIReady = ok;
  const s = document.createElement('script');
  s.src = 'https://www.youtube.com/iframe_api';
  s.onerror = () => say('YouTube could not be loaded. No internet?', 8000);
  document.head.append(s);
});
const playing = () => ready && yt.getPlayerState() === 1;
const busy = () => ready && yt.getPlayerState() === 3;

async function openPlayer(video, at) {
  await api;
  if (!cut || cut.video !== video) return;
  ready = started = false;
  want = null;
  $('stage').innerHTML = '<div id="player"></div>';
  const size = stageSize();
  yt = new YT.Player('player', {
    width: size.w,
    height: size.h,
    videoId: video,
    playerVars: { playsinline: 1, controls: 0, disablekb: 1, fs: 0, rel: 0, iv_load_policy: 3, start: Math.floor(at / 1000), origin: location.origin },
    events: {
      onReady: () => {
        ready = true;
        fitStage();
        about();
        say('Tap the video to start', 6000);
      },
      onStateChange: (e) => {
        if (e.data === 1 && !started) {
          started = true;
          say('');
          jump(S.t);
        } else if (e.data === 1 && adSeen) jump(S.t);
        if (e.data === 1) adSeen = false;
        if (e.data === 1) about();
        drawPlay();
      },
      onError: (e) => say({ 100: 'This video is gone or private', 101: 'The channel does not allow this video on other pages', 150: 'The channel does not allow this video on other pages', 153: 'YouTube refused the player (error 153)' }[e.data] || `YouTube error ${e.data}`, 12000),
    },
  });
}
/** Title, channel and length as the player knows them. */
function about() {
  const d = (yt.getVideoData && yt.getVideoData()) || {};
  const dur = Math.round((yt.getDuration() || 0) * 1000);
  if ((d.title && d.title !== cut.title) || (d.author && d.author !== cut.channel) || (dur && dur !== cut.dur)) {
    cut = { ...cut, title: d.title || cut.title, channel: d.author || cut.channel, dur: dur || cut.dur };
    keep();
    head();
  }
}
const nameOf = (c) => c.title.replace(/[​-‏⁠﻿]/g, '').trim() || c.channel || 'Untitled';

/** Go to a time. live = while dragging: not more often than the player can follow. */
function jump(ms, live) {
  S.t = clamp(Math.round(ms), 0, cut.dur ? cut.dur - 50 : Infinity);
  want = { ms: S.t, at: performance.now() };
  clearTimeout(seekT);
  if (!ready || !started) return;
  const go = () => {
    lastSeek = performance.now();
    want = { ms: S.t, at: lastSeek };
    yt.seekTo(S.t / 1000, true);
  };
  const wait = live ? 220 - (performance.now() - lastSeek) : 0;
  if (wait > 0) seekT = setTimeout(go, wait);
  else go();
}
function play() {
  if (!ready) return say('One moment, the video is loading');
  yt.playVideo();
  setTimeout(() => !started && !inAd() && say('Tap the video itself once', 5000), 1200);
}
function pause() {
  if (ready) yt.pauseVideo();
}

/** The time now: what the player says, run on smoothly between its reports; after a jump the time we asked for. */
function readTime(now) {
  if (!ready) return;
  const g = yt.getCurrentTime() * 1000;
  const st = yt.getPlayerState();
  if (st === -1 || st === 3) {
    // Time that runs although the video doesn't = an ad. Our place stays where it is.
    if (base.g >= 0 && g !== base.g && now - base.at < 1500 && Math.abs(g - S.t) > 1500) {
      if (!inAd()) say('Ad. The video goes on right after it', 60000);
      adAt = now;
      adSeen = true;
    }
    if (g !== base.g) base = { g, at: now };
    return;
  }
  if (adSeen && started) return;
  if (S.drag || !started) return;
  if (want) {
    // there, or already a little past it when it is playing
    const past = g - want.ms;
    if (past > -180 && past < (playing() ? now - want.at + 250 : 180) && now - want.at > 60) {
      if (playing()) want = null;
      else return (S.t = want.ms);
    } else if (now - want.at > 4000 && !busy()) want = null;
    else return (S.t = want ? want.ms : S.t);
  }
  if (!playing()) {
    if (Math.abs(g - S.t) > 40) S.t = Math.round(g);
    base = { g, at: now };
    return;
  }
  if (g !== base.g) base = { g, at: now };
  S.t = Math.round(base.g + Math.min(600, (now - base.at) * (yt.getPlaybackRate() || 1)));
}

// ---------------------------------------------------------------- playing the cut: part after part
function runCut(from = 0) {
  if (!cut.parts.length) return say('Mark a part first');
  S.run = from;
  S.sel = null;
  jump(cut.parts[from].a);
  play();
  render();
}
function stopRun() {
  if (S.run == null) return;
  S.run = null;
  render();
}
function followRun() {
  if (S.run == null || want || !playing()) return;
  const p = cut.parts[S.run];
  if (!p) return stopRun();
  if (S.t < p.b - 25) return;
  if (S.run + 1 < cut.parts.length) {
    const n = cut.parts[++S.run];
    if (Math.abs(n.a - p.b) > 30) jump(n.a);
    list();
  } else {
    pause();
    S.run = null;
    jump(p.b);
    render();
  }
}

// ---------------------------------------------------------------- timeline
const cv = $('cv');
const g2 = cv.getContext('2d');
const H = { ruler: 30, part: 34, partH: 62, text: 102, textH: 34 };
let W = 0;
const viewT = () => (S.view == null ? S.t : S.view);
const xOf = (ms) => W / 2 + ((ms - viewT()) / 1000) * S.pps;
const tAt = (x) => viewT() + ((x - W / 2) / S.pps) * 1000;
const STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];

function draw() {
  const dpr = devicePixelRatio || 1;
  const w = cv.clientWidth,
    h = cv.clientHeight;
  if (!w) return;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) (cv.width = Math.round(w * dpr)), (cv.height = Math.round(h * dpr));
  W = w;
  g2.setTransform(dpr, 0, 0, dpr, 0, 0);
  g2.fillStyle = '#0f0f11';
  g2.fillRect(0, 0, w, h);
  g2.textBaseline = 'middle';
  // ruler
  const st = STEPS.find((s) => s * S.pps >= 84) || 3600;
  g2.font = "500 12px 'IBM Plex Mono', monospace";
  g2.textAlign = 'left';
  for (let s = Math.max(0, Math.floor(tAt(0) / 1000 / st) * st); s * 1000 < tAt(w); s += st) {
    const x = Math.round(xOf(s * 1000)) + 0.5;
    g2.fillStyle = '#34343a';
    g2.fillRect(x, 0, 1, h);
    g2.fillStyle = '#a3a3a9';
    g2.fillText(C.fmt(Math.round(s * 1000), st < 1 ? 1 : 0), x + 5, 12);
  }
  const end = cut.dur ? xOf(cut.dur) : Infinity;
  g2.fillStyle = 'rgba(0,0,0,0.6)';
  if (xOf(0) > 0) g2.fillRect(0, 0, xOf(0), h);
  if (end < w) g2.fillRect(end, 0, w - end, h);
  // a start that waits for its end
  if (S.pend != null) {
    const a = xOf(S.pend),
      b = xOf(Math.max(S.pend, S.t));
    g2.fillStyle = 'rgba(71,102,242,0.28)';
    g2.fillRect(a, H.part, b - a, H.partH);
    g2.fillStyle = '#9db8ff';
    g2.fillRect(a - 2, H.part, 4, H.partH);
  }
  const box = (a, b, y, hh, fill, line, label, sel) => {
    const x0 = Math.max(-20, a),
      x1 = Math.min(w + 20, b);
    if (x1 < 0 || x0 > w) return;
    const bw = Math.max(3, x1 - x0);
    g2.fillStyle = fill;
    g2.beginPath();
    g2.roundRect(x0, y, bw, hh, 4);
    g2.fill();
    g2.lineWidth = sel ? 2.5 : 1;
    g2.strokeStyle = line;
    g2.stroke();
    if (bw > 26) {
      g2.save();
      g2.beginPath();
      g2.rect(x0 + 4, y, bw - 8, hh);
      g2.clip();
      g2.fillStyle = '#fff';
      g2.fillText(label, Math.max(x0, 0) + (sel ? 22 : 9), y + hh / 2);
      g2.restore();
    }
  };
  const grips = (a, b, y, hh, left) => {
    for (const [x, on] of [[a, left], [b, true]]) {
      if (!on) continue;
      g2.fillStyle = '#9db8ff';
      g2.beginPath();
      g2.roundRect(x - 8, y - 3, 16, hh + 6, 5);
      g2.fill();
      g2.fillStyle = '#0c0c0d';
      g2.fillRect(x - 1, y + hh / 2 - 9, 2, 18);
    }
  };
  g2.font = "600 14px 'Schibsted Grotesk', sans-serif";
  const inOrder = cut.parts.map((p, i) => ({ p, i })).sort((x, y) => (x.p.id === S.sel) - (y.p.id === S.sel));
  for (const { p, i } of inOrder) box(xOf(p.a), xOf(p.b), H.part, H.partH, p.id === S.sel ? '#4766f2' : '#2b3b86', p.id === S.sel ? '#fff' : '#5f78e6', `${i + 1}   ${((p.b - p.a) / 1000).toFixed(1)} s`, p.id === S.sel);
  for (const x of cut.texts) box(xOf(x.t), xOf(x.t + x.d), H.text, H.textH, x.id === S.sel ? '#8a56c9' : '#4b2f6e', x.id === S.sel ? '#fff' : '#8a5fc0', x.text.replace(/\n/g, ' '), x.id === S.sel);
  for (const x of cut.notes) {
    const px = xOf(x.t);
    if (px < -160 || px > w) continue;
    const sel = x.id === S.sel;
    g2.fillStyle = sel ? '#ffd75e' : '#c99a1f';
    g2.fillRect(px - 1, 22, 2, h - 22);
    const tw = Math.min(150, g2.measureText(x.text).width + 14);
    g2.beginPath();
    g2.roundRect(px - 1, h - 21, tw, 20, 3);
    g2.fill();
    g2.save();
    g2.beginPath();
    g2.rect(px, h - 21, tw - 6, 20);
    g2.clip();
    g2.fillStyle = '#17120a';
    g2.fillText(x.text, px + 5, h - 10);
    g2.restore();
  }
  const sel = cut.parts.find((p) => p.id === S.sel);
  const tx = cut.texts.find((p) => p.id === S.sel);
  if (sel) grips(xOf(sel.a), xOf(sel.b), H.part, H.partH, true);
  if (tx) grips(xOf(tx.t), xOf(tx.t + tx.d), H.text, H.textH, true);
  // the playhead never moves — the video slides under it
  const hx = S.drag && S.drag.edge ? xOf(S.t) : W / 2;
  g2.fillStyle = '#fff';
  g2.fillRect(hx - 1, 0, 2, h);
  g2.beginPath();
  g2.moveTo(hx - 8, 0);
  g2.lineTo(hx + 8, 0);
  g2.lineTo(hx, 11);
  g2.fill();
}

/** What lies at a point: { id, kind, edge } (edges of the picked thing first, they are wide). */
function hit(x, y) {
  const near = (a, b) => (Math.min(Math.abs(x - a), Math.abs(x - b)) > 26 ? null : Math.abs(x - a) < Math.abs(x - b) || (a === b && x < a) ? 'a' : 'b');
  const p = cut.parts.find((q) => q.id === S.sel);
  if (p && y > H.part - 8 && y < H.part + H.partH + 8) {
    const e = near(xOf(p.a), xOf(p.b));
    if (e) return { id: p.id, kind: 'part', edge: e };
  }
  const q = cut.texts.find((z) => z.id === S.sel);
  if (q && y > H.text - 4) {
    const e = near(xOf(q.t), xOf(q.t + q.d));
    if (e) return { id: q.id, kind: 'text', edge: e };
  }
  const n = cut.notes.find((z) => x > xOf(z.t) - 14 && x < xOf(z.t) + (y > cv.clientHeight - 26 ? 120 : 14) && (y < H.ruler || y > cv.clientHeight - 26));
  if (n) return { id: n.id, kind: 'note' };
  const t = tAt(x);
  if (y > H.text - 2) {
    const z = [...cut.texts].reverse().find((k) => t >= k.t - 250 && t < k.t + k.d + 250);
    if (z) return { id: z.id, kind: 'text' };
  } else if (y > H.part - 4) {
    const pad = (8 / S.pps) * 1000;
    const z = [...cut.parts].reverse().find((k) => t >= k.a - pad && t < k.b + pad);
    if (z) return { id: z.id, kind: 'part' };
  }
  return null;
}

const fingers = new Map();
let pinch = null;
let glide = 0;
const local = (e) => {
  const r = cv.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
};
cv.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  // the palm next to the Pencil doesn't count
  if (e.pointerType === 'touch' && [...fingers.values()].some((f) => f.pen)) return;
  cv.setPointerCapture(e.pointerId);
  cancelAnimationFrame(glide);
  const p = local(e);
  fingers.set(e.pointerId, { ...p, pen: e.pointerType === 'pen' });
  if (fingers.size === 2) {
    const [a, b] = [...fingers.values()];
    if (S.drag && S.drag.edge) return;
    pinch = { d: Math.max(20, Math.abs(a.x - b.x)), pps: S.pps };
    if (S.drag) S.drag.moved = true;
    return;
  }
  if (fingers.size > 1) return;
  const h = hit(p.x, p.y);
  const was = playing();
  S.drag = { id: e.pointerId, x0: p.x, t0: S.t, hit: h, moved: false, was, v: 0, lx: p.x, lt: performance.now(), before: cut };
  if (h && (h.edge || (h.id === S.sel && h.kind !== 'part'))) {
    S.drag.edge = h.edge || 'move';
    const it = cut.parts.find((q) => q.id === h.id) || cut.texts.find((q) => q.id === h.id) || cut.notes.find((q) => q.id === h.id);
    S.drag.from = h.kind === 'part' ? it[h.edge] : h.edge === 'b' ? it.t + it.d : it.t;
    S.view = S.t;
  }
});
cv.addEventListener('pointermove', (e) => {
  const f = fingers.get(e.pointerId);
  if (!f) return;
  Object.assign(f, local(e));
  if (pinch && fingers.size >= 2) {
    const [a, b] = [...fingers.values()];
    S.pps = clamp((pinch.pps * Math.max(20, Math.abs(a.x - b.x))) / pinch.d, PPS_MIN, PPS_MAX);
    return;
  }
  const d = S.drag;
  if (!d || d.id !== e.pointerId) return;
  if (!d.moved) {
    if (Math.abs(f.x - d.x0) < 5) return;
    d.moved = true;
    stopRun();
    if (d.was) pause();
  }
  const now = performance.now();
  const dt = ((f.x - d.x0) / S.pps) * 1000;
  if (d.edge) {
    const t = Math.max(0, d.from + dt);
    const id = d.hit.id;
    if (d.hit.kind === 'part') cut = C.setEdge(d.before, id, d.edge, t);
    else if (d.hit.kind === 'note') cut = { ...d.before, notes: d.before.notes.map((q) => (q.id === id ? { ...q, t: Math.round(t) } : q)) };
    else
      cut = {
        ...d.before,
        texts: d.before.texts.map((q) => {
          if (q.id !== id) return q;
          if (d.edge === 'move') return { ...q, t: Math.round(t) };
          if (d.edge === 'b') return { ...q, d: Math.round(Math.max(300, t - q.t)) };
          const a = Math.round(Math.min(t, q.t + q.d - 300));
          return { ...q, t: a, d: q.t + q.d - a };
        }),
      };
    const p = cut.parts.find((q) => q.id === id);
    const z = cut.texts.find((q) => q.id === id) || cut.notes.find((q) => q.id === id);
    jump(p ? p[d.edge] : d.edge === 'b' ? z.t + z.d : z.t, true);
  } else {
    if (now - d.lt > 4) {
      d.v = 0.7 * d.v + (0.3 * (f.x - d.lx)) / (now - d.lt);
      d.lx = f.x;
      d.lt = now;
    }
    jump(d.t0 - dt, true);
  }
});
const lift = (e) => {
  const f = fingers.get(e.pointerId);
  if (!f) return;
  fingers.delete(e.pointerId);
  if (pinch) {
    if (fingers.size < 2) pinch = null;
    // the finger that stays goes on sliding from here
    const [id] = fingers.keys();
    if (S.drag && id !== undefined) Object.assign(S.drag, { id, x0: fingers.get(id).x, t0: S.t, v: 0 });
    else if (!fingers.size) S.drag = null;
    keep();
    return;
  }
  const d = S.drag;
  if (!d || d.id !== e.pointerId) return;
  S.drag = null;
  if (d.edge) {
    const from = S.view;
    if (d.moved) {
      const next = cut;
      cut = d.before;
      change(next);
      jump(S.t);
      settle(from, S.t);
    } else {
      S.view = null;
      if (d.hit.kind !== 'part' && !d.hit.edge) edit(d.hit.id);
    }
    return;
  }
  if (!d.moved) {
    // a tap: pick what is there, else go there
    if (d.hit) {
      const again = S.sel === d.hit.id;
      S.sel = again && d.hit.kind === 'part' ? null : d.hit.id;
      render();
    } else {
      const to = clamp(tAt(f.x), 0, cut.dur || Infinity);
      const was = S.t;
      S.sel = null;
      stopRun();
      render();
      jump(to);
      settle(was, S.t);
    }
    return;
  }
  // let go while moving: it glides on
  let v = performance.now() - d.lt < 60 ? d.v : 0;
  if (Math.abs(v) < 0.25) return jump(S.t), keep();
  let last = performance.now();
  const run = (n) => {
    const dt = Math.min(40, n - last);
    last = n;
    v *= Math.exp(-dt / 260);
    jump(S.t - ((v * dt) / S.pps) * 1000, true);
    if (Math.abs(v) > 0.02) glide = requestAnimationFrame(run);
    else jump(S.t), keep();
  };
  glide = requestAnimationFrame(run);
};
cv.addEventListener('pointerup', lift);
cv.addEventListener('pointercancel', lift);
cv.addEventListener('wheel', (e) => {
  e.preventDefault();
  S.pps = clamp(S.pps * Math.exp(-e.deltaY / 400), PPS_MIN, PPS_MAX);
}, { passive: false });

/** Slide the view from one time to another (after an edge was dragged / a tap): you see where you went. */
function settle(from, to) {
  const t0 = performance.now();
  const run = (n) => {
    const k = Math.min(1, (n - t0) / 180);
    S.view = k < 1 && !S.drag ? from + (to - from) * (1 - (1 - k) ** 3) : null;
    if (S.view != null) requestAnimationFrame(run);
  };
  S.view = from;
  requestAnimationFrame(run);
}
function zoom(k) {
  S.pps = clamp(S.pps * k, PPS_MIN, PPS_MAX);
  keep();
}
function fit() {
  const l = [...cut.parts.flatMap((p) => [p.a, p.b]), ...cut.texts.map((x) => x.t), ...cut.notes.map((x) => x.t)];
  if (!l.length) return (S.pps = 24);
  const a = Math.min(...l),
    b = Math.max(...l);
  S.pps = clamp((W * 0.9) / Math.max(2, (b - a) / 1000), PPS_MIN, PPS_MAX);
  stopRun();
  jump((a + b) / 2);
  keep();
}

// ---------------------------------------------------------------- marking
const selPart = () => cut.parts.find((p) => p.id === S.sel);
function setIn() {
  const p = selPart();
  if (p && S.t < p.b - C.MIN_PART) return change(C.setEdge(cut, p.id, 'a', S.t));
  S.sel = null;
  S.pend = S.t;
  render();
}
function setOut() {
  const p = selPart();
  if (p) {
    if (S.t <= p.a + C.MIN_PART) return say('The end has to be after the start');
    return change(C.setEdge(cut, p.id, 'b', S.t));
  }
  if (S.pend == null) return say('Tap "Start here" first');
  const r = C.addPart(cut, S.pend, S.t);
  if (!r.id) return say('The end has to be after the start');
  S.pend = null;
  change(r.cut);
}
function split() {
  const r = C.splitPart(cut, S.t, S.sel);
  if (!r.id) return say('Put the playhead inside a part');
  S.sel = r.id;
  change(r.cut);
}
function del() {
  if (S.sel) {
    const id = S.sel;
    S.sel = null;
    return change(C.removeItem(cut, id));
  }
  if (S.pend != null) return (S.pend = null), render();
  const p = C.partAt(cut, S.t);
  if (!p) return say('Tap a part first');
  change(C.removeItem(cut, p.id));
}

// ---------------------------------------------------------------- texts, notes, sheets
function sheet({ title, text, pre, msg, ph, mode = 'text', buttons }) {
  $('shTitle').textContent = title;
  $('shText').hidden = text == null;
  $('shText').value = text || '';
  $('shText').placeholder = ph || '';
  $('shText').rows = mode === 'time' ? 1 : 3;
  $('shText').inputMode = mode === 'time' ? 'decimal' : 'text';
  $('shPre').hidden = pre == null;
  $('shPre').textContent = pre || '';
  $('shMsg').textContent = msg || '';
  $('shBtns').replaceChildren(
    ...buttons.filter(Boolean).map((b) => {
      const el = document.createElement('button');
      el.type = 'button';
      el.textContent = b.label;
      if (b.id) el.id = b.id;
      el.className = `${b.main ? 'main' : ''} ${b.left ? 'left' : ''}`;
      el.onclick = b.run;
      return el;
    })
  );
  $('sheet').hidden = false;
  if (text != null) $('shText').focus();
}
const closeSheet = () => ((document.activeElement && document.activeElement.blur()), ($('sheet').hidden = true));
let onOutside = closeSheet;
$('sheet').addEventListener('pointerdown', (e) => e.target === $('sheet') && (e.preventDefault(), onOutside()));
$('sheet').querySelector('form').addEventListener('submit', (e) => e.preventDefault());

function edit(id) {
  const text = cut.texts.find((x) => x.id === id);
  const it = text || cut.notes.find((x) => x.id === id);
  if (!it) return;
  pause();
  const done = () => {
    const v = $('shText').value.trim();
    closeSheet();
    if (!v) return change(C.removeItem(cut, id));
    const put = (l) => l.map((x) => (x.id === id ? { ...x, text: v } : x));
    if (v !== it.text) change({ ...cut, texts: put(cut.texts), notes: put(cut.notes) });
  };
  onOutside = done;
  sheet({
    title: text ? `Text at ${C.fmt(it.t, 1)}` : `Note at ${C.fmt(it.t, 1)}`,
    text: it.text,
    buttons: [{ label: 'Delete', left: true, run: () => (closeSheet(), (S.sel = null), change(C.removeItem(cut, id))) }, { label: 'Done', main: true, id: 'shDone', run: done }],
  });
}
function add(kind) {
  pause();
  const t = Math.round(S.t);
  const done = () => {
    const v = $('shText').value.trim();
    closeSheet();
    if (!v) return;
    const it = { id: C.uid(), t, text: v, ...(kind === 'texts' ? { d: 2000 } : {}) };
    S.sel = it.id;
    change({ ...cut, [kind]: [...cut[kind], it] });
  };
  onOutside = done;
  sheet({ title: kind === 'texts' ? `Text at ${C.fmt(t, 1)}` : `Note at ${C.fmt(t, 1)}`, text: '', ph: kind === 'texts' ? 'What should stand there?' : 'Money sound here, zoom on the face …', buttons: [{ label: 'Cancel', run: closeSheet }, { label: 'Add', main: true, id: 'shDone', run: done }] });
}
function askTime() {
  pause();
  const go = () => {
    const t = C.parseTime($('shText').value);
    if (t == null) return ($('shMsg').textContent = 'Like 12:30 or 1:02:30.5');
    closeSheet();
    stopRun();
    jump(t);
  };
  onOutside = closeSheet;
  sheet({ title: 'Go to', text: C.fmt(S.t, 1), mode: 'time', buttons: [{ label: 'Cancel', run: closeSheet }, { label: 'Go', main: true, id: 'shDone', run: go }] });
  $('shText').select();
}
function send() {
  if (!cut.parts.length) return say('Mark a part first');
  pause();
  const text = C.toText(cut);
  const file = new File([text], C.fileName(cut), { type: 'text/plain' });
  const sent = (m) => {
    cut = { ...cut, sent: Date.now() };
    keep();
    $('shMsg').textContent = m;
  };
  const canShare = !!(navigator.canShare && navigator.canShare({ files: [file] }));
  onOutside = closeSheet;
  sheet({
    title: `${cut.parts.length} part${cut.parts.length > 1 ? 's' : ''}, ${C.fmt(C.total(cut), 1)}`,
    pre: text,
    buttons: [
      { label: 'Close', left: true, run: closeSheet },
      {
        label: 'Copy text',
        id: 'shCopy',
        run: () =>
          navigator.clipboard.writeText(text).then(
            () => sent('Copied'),
            () => ($('shMsg').textContent = 'Copying was not allowed')
          ),
      },
      {
        label: canShare ? 'Share file' : 'Save file',
        main: true,
        id: 'shShare',
        run: () => {
          if (canShare)
            return navigator.share({ files: [file] }).then(
              () => sent('Sent'),
              (e) => e.name !== 'AbortError' && ($('shMsg').textContent = `Sharing failed: ${e.message}`)
            );
          const a = document.createElement('a');
          a.href = URL.createObjectURL(file);
          a.download = file.name;
          a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 5000);
          sent('Saved');
        },
      },
    ],
  });
}

// ---------------------------------------------------------------- drawing the rest
const ICON = { play: '<svg viewBox="0 0 24 24"><path d="M7 4.5v15l13-7.5z"/></svg>', pause: '<svg viewBox="0 0 24 24"><path d="M6 4.5h4.2v15H6zM13.8 4.5H18v15h-4.2z"/></svg>' };
function drawPlay() {
  const on = ready && [1, 3].includes(yt.getPlayerState()) && started;
  if ($('play').dataset.on === String(on)) return;
  $('play').dataset.on = on;
  $('play').innerHTML = on ? ICON.pause : ICON.play;
  $('play').setAttribute('aria-label', on ? 'Pause' : 'Play');
}
function head() {
  $('title').textContent = nameOf(cut);
}
let shownRun = null;
function list() {
  const box = $('list');
  const rows = [];
  const row = (id, n, main, side, grip) => {
    const el = document.createElement('div');
    el.className = `row ${S.sel === id ? 'sel' : ''} ${S.run != null && cut.parts[S.run] && cut.parts[S.run].id === id ? 'now' : ''}`;
    el.dataset.id = id;
    const b = document.createElement('button');
    for (const [tag, v] of [['i', n], ['b', main], ['em', side]]) b.append(Object.assign(document.createElement(tag), { textContent: v }));
    el.append(b);
    if (grip) {
      const g = document.createElement('span');
      g.className = 'grip';
      g.innerHTML = '<svg viewBox="0 0 24 24"><path d="M5 9h14M5 15h14"/></svg>';
      g.onpointerdown = (e) => sortDrag(e, el, id);
      el.append(g);
    }
    rows.push(el);
    return b;
  };
  cut.parts.forEach((p, i) => {
    row(p.id, i + 1, C.fmt(p.a, 1), `${((p.b - p.a) / 1000).toFixed(1)} s`, cut.parts.length > 1).onclick = () => {
      stopRun();
      S.sel = p.id;
      jump(p.a);
      render();
    };
  });
  for (const x of [...cut.texts.map((q) => ['T', q]), ...cut.notes.map((q) => ['!', q])].sort((a, b) => a[1].t - b[1].t)) {
    const [k, q] = x;
    row(q.id, k, q.text.replace(/\n/g, ' '), C.fmt(q.t, 1)).onclick = () => {
      stopRun();
      const again = S.sel === q.id;
      S.sel = q.id;
      jump(q.t);
      render();
      if (again) edit(q.id);
    };
  }
  if (!rows.length) rows.push(Object.assign(document.createElement('p'), { textContent: 'Start here, then End here: that is a part.' }));
  box.replaceChildren(...rows);
  shownRun = S.run;
}
/** Drag a part by its grip to another place in the order. */
function sortDrag(e, el, id) {
  e.preventDefault();
  const rows = [...$('list').querySelectorAll('.row')].slice(0, cut.parts.length);
  const from = rows.indexOf(el);
  const h = rows.length > 1 ? rows[1].offsetTop - rows[0].offsetTop : el.offsetHeight;
  const y0 = e.clientY;
  let to = from;
  el.classList.add('lift');
  el.setPointerCapture(e.pointerId);
  const move = (ev) => {
    const dy = clamp(ev.clientY - y0, -from * h, (rows.length - 1 - from) * h);
    el.style.transform = `translateY(${dy}px)`;
    to = clamp(from + Math.round(dy / h), 0, rows.length - 1);
    rows.forEach((r, i) => r !== el && ((r.style.transition = 'transform 0.12s'), (r.style.transform = `translateY(${i > from && i <= to ? -h : i < from && i >= to ? h : 0}px)`)));
  };
  const up = () => {
    el.removeEventListener('pointermove', move);
    el.removeEventListener('pointerup', up);
    el.removeEventListener('pointercancel', up);
    to !== from ? change(C.moveItem(cut, id, to)) : list();
  };
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
}
function render() {
  head();
  list();
  $('undo').disabled = !undo.length;
  $('redo').disabled = !redo.length;
  $('in').classList.toggle('on', S.pend != null);
  $('playCut').disabled = !cut.parts.length;
  $('playCut').textContent = S.run != null ? 'Stop' : cut.parts.length ? `Play cut   ${C.fmt(C.total(cut), 1)}` : 'Play cut';
}
function stageSize() {
  const s = $('stage');
  const w = Math.min(s.clientWidth, (s.clientHeight * 16) / 9);
  return { w: Math.floor(w), h: Math.floor((w * 9) / 16) };
}
function fitStage() {
  if (!cut || !ready) return;
  const { w, h } = stageSize();
  yt.setSize(w, h);
}
new ResizeObserver(fitStage).observe($('stage'));

let shownT = '';
let adMsg = false;
function frame(now) {
  if (cut && !$('edit').hidden) {
    readTime(now);
    followRun();
    draw();
    drawPlay();
    if (adMsg !== inAd()) (adMsg = inAd()) || say('');
    const t = C.fmt(S.t, 1);
    if (t !== shownT) $('time').textContent = shownT = t;
    if (shownRun !== S.run) list();
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// ---------------------------------------------------------------- the two screens
function open(c) {
  cut = c;
  undo = [];
  redo = [];
  Object.assign(S, { t: c.at || 0, pps: clamp(c.pps || 24, PPS_MIN, PPS_MAX), sel: null, pend: null, run: null, drag: null, view: null });
  $('home').hidden = true;
  $('edit').hidden = false;
  keep();
  render();
  openPlayer(c.video, S.t);
}
function home() {
  if (cut) {
    keep();
    store();
    // opened and left again without doing anything: nothing to keep
    if (!cut.parts.length && !cut.texts.length && !cut.notes.length) (all = all.filter((c) => c.id !== cut.id)), store();
  }
  if (yt && yt.destroy) yt.destroy();
  yt = cut = null;
  ready = started = false;
  $('stage').replaceChildren();
  $('edit').hidden = true;
  $('home').hidden = false;
  $('link').value = '';
  linkTyped();
  $('homeMsg').textContent = '';
  drafts();
}
function drafts() {
  $('drafts').replaceChildren(
    ...all.map((c) => {
      const el = document.createElement('div');
      el.className = 'draft';
      const b = document.createElement('button');
      b.append(Object.assign(document.createElement('img'), { src: `https://i.ytimg.com/vi/${c.video}/mqdefault.jpg`, alt: '' }), Object.assign(document.createElement('b'), { textContent: nameOf(c) }), Object.assign(document.createElement('span'), { textContent: `${c.parts.length} part${c.parts.length === 1 ? '' : 's'}, ${C.fmt(C.total(c), 0)}${c.sent ? ', sent' : ''}` }));
      b.onclick = () => open(c);
      const x = Object.assign(document.createElement('button'), { className: 'x', textContent: 'Delete' });
      x.onclick = () => {
        if (!x.classList.contains('sure')) {
          x.classList.add('sure');
          x.textContent = 'Really?';
          return void setTimeout(() => (x.classList.remove('sure'), (x.textContent = 'Delete')), 2500);
        }
        all = all.filter((k) => k.id !== c.id);
        store();
        drafts();
      };
      el.append(b, x);
      return el;
    })
  );
}
function openLink(text) {
  const r = C.readLink(text);
  if (r.error) return ($('homeMsg').textContent = r.error);
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  open(C.newCut(r));
}
function linkTyped() {
  const on = !!$('link').value.trim();
  $('go').hidden = !on;
  $('paste').hidden = on;
}

// ---------------------------------------------------------------- buttons
$('link').addEventListener('input', linkTyped);
$('open').addEventListener('submit', (e) => (e.preventDefault(), openLink($('link').value)));
$('paste').onclick = async () => {
  try {
    openLink(await navigator.clipboard.readText());
  } catch {
    $('homeMsg').textContent = 'Not allowed. Tap into the field and paste there.';
    $('link').focus();
  }
};
$('back').onclick = home;
$('undo').onclick = () => step(undo, redo);
$('redo').onclick = () => step(redo, undo);
$('send').onclick = send;
$('play').onclick = () => (playing() || busy() ? pause() : play());
$('playCut').onclick = () => {
  if (S.run != null) return pause(), stopRun();
  runCut(0);
};
$('time').onclick = askTime;
$('in').onclick = () => (stopRun(), setIn());
$('out').onclick = () => (stopRun(), setOut());
$('split').onclick = () => (stopRun(), split());
$('del').onclick = () => (stopRun(), del());
$('addText').onclick = () => add('texts');
$('addNote').onclick = () => add('notes');
$('zin').onclick = () => zoom(1.6);
$('zout').onclick = () => zoom(1 / 1.6);
$('fit').onclick = fit;
for (const b of document.querySelectorAll('[data-step]')) {
  let t1, t2;
  const go = () => (stopRun(), jump(S.t + Number(b.dataset.step)));
  const off = () => (clearTimeout(t1), clearInterval(t2));
  b.addEventListener('pointerdown', () => {
    off();
    // small steps are for the exact frame: the picture stands still
    if (Math.abs(b.dataset.step) < 1000) pause();
    go();
    t1 = setTimeout(() => (t2 = setInterval(go, 170)), 420);
  });
  for (const k of ['pointerup', 'pointercancel', 'pointerleave']) b.addEventListener(k, off);
}
// Safari's own pinch zoom stays out
for (const k of ['gesturestart', 'gesturechange']) document.addEventListener(k, (e) => e.preventDefault());
document.addEventListener('dblclick', (e) => e.preventDefault());

// a keyboard, when there is one
document.addEventListener('keydown', (e) => {
  if (!cut || !$('sheet').hidden || e.metaKey || e.altKey) return;
  if (e.ctrlKey) return void (e.key.toLowerCase() === 'z' && (e.preventDefault(), e.shiftKey ? step(redo, undo) : step(undo, redo)));
  const k = { ' ': () => $('play').onclick(), i: setIn, o: setOut, s: split, Delete: del, Backspace: del, ArrowLeft: () => jump(S.t - (e.shiftKey ? 1000 : 100)), ArrowRight: () => jump(S.t + (e.shiftKey ? 1000 : 100)) }[e.key];
  if (k) (e.preventDefault(), k());
});

const given = new URLSearchParams(location.search).get('url');
if (given) (history.replaceState(null, '', location.pathname), openLink(given));
if (!cut) home();
// read-only view for tests
window.__cut = { get cut() { return cut; }, S, get yt() { return yt; }, get started() { return started; } };
