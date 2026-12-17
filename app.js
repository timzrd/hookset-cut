// The cut page: YouTube's own player on top, below it the cut itself: pieces without gaps that slide under a fixed playhead.
// Everything stays in this browser (localStorage); "Send to PC" hands a small text file to the share sheet.
import * as C from './core.mjs?v=5';

const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const PPS_MIN = 1;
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
  cut = { ...cut, at: Math.round(S.u), pps: S.pps };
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
/** u = the playhead in the finished cut (ms), i = the piece there, t = the moment of the video there, sel = picked piece / text / note */
const S = { u: 0, i: 0, t: 0, pps: 14, sel: null, drag: null, view: null };

let msgT = 0;
function say(text, ms = 2600) {
  $('msg').textContent = text;
  clearTimeout(msgT);
  if (text) msgT = setTimeout(() => ($('msg').textContent = ''), ms);
}
/** One step: the new cut and where the playhead goes. */
function change(next, u = S.u) {
  if (next === cut) return;
  undo.push({ cut, u: S.u });
  if (undo.length > 200) undo.shift();
  redo = [];
  cut = { ...next, updated: Date.now(), sent: 0 };
  settled(u);
}
function step(from, to) {
  if (!from.length) return;
  to.push({ cut, u: S.u });
  const s = from.pop();
  cut = { ...s.cut, title: cut.title, channel: cut.channel, dur: cut.dur, updated: Date.now(), sent: 0 };
  settled(s.u);
}
function settled(u) {
  if (![...cut.parts, ...cut.texts, ...cut.notes].some((x) => x.id === S.sel)) S.sel = null;
  place(u);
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
let asked = 0; // where the player was last sent to
let lastG = 0; // where the video itself was last seen
let lastRead = 0;
const inAd = () => performance.now() - adAt < 1200;
const api = new Promise((ok) => {
  window.onYouTubeIframeAPIReady = ok;
  const s = document.createElement('script');
  s.src = 'https://www.youtube.com/iframe_api';
  s.onerror = () => say('YouTube could not be loaded. No internet?', 8000);
  document.head.append(s);
});
const playing = () => ready && yt.getPlayerState() === 1;
/** How fast it plays; stays as picked, also for the next cut. 2 is the most YouTube offers. */
const SPEEDS = [1, 1.5, 2];
let speed = SPEEDS.find((x) => String(x) === localStorage.getItem('hookset-cut-speed')) || 1;
function setSpeed(v) {
  speed = v;
  localStorage.setItem('hookset-cut-speed', v);
  $('speed').textContent = `${v}×`;
  $('speed').classList.toggle('on', v !== 1);
  if (ready) yt.setPlaybackRate(v);
}
const busy = () => ready && yt.getPlayerState() === 3;

async function openPlayer(video, at) {
  await api;
  if (!cut || cut.video !== video) return;
  ready = started = false;
  want = null;
  asked = lastG = Math.floor(at / 1000) * 1000;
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
        if (speed !== 1) yt.setPlaybackRate(speed);
        fitStage();
        about();
        if (!$('msg').textContent) say('Tap the video to start', 6000);
      },
      onStateChange: (e) => {
        if (e.data === 1 && !started) {
          started = true;
          want = null;
          say('');
        }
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
const nameOf = (c) => c.name || c.title.replace(/[​-‏⁠﻿]/g, '').trim() || c.channel || 'Untitled';

/** Show a moment of the video. live = while dragging: not more often than the player can follow. */
function jump(ms, live) {
  S.t = clamp(Math.round(ms), 0, cut.dur ? cut.dur - 50 : Infinity);
  want = { ms: S.t, at: performance.now() };
  clearTimeout(seekT);
  if (!ready || !started) return;
  const go = () => {
    lastSeek = performance.now();
    want = { ms: S.t, at: lastSeek };
    asked = S.t;
    yt.seekTo(S.t / 1000, true);
  };
  const wait = live ? 220 - (performance.now() - lastSeek) : 0;
  if (wait > 0) seekT = setTimeout(go, wait);
  else go();
}
/** Put the playhead on a moment of the cut. */
function place(u, live) {
  S.u = clamp(u, 0, C.total(cut));
  const q = C.at(cut, S.u);
  S.i = q.i;
  // the picture is there already (a cut while it plays)
  if (Math.abs(q.t - S.t) < 60 && !live && (!want || Math.abs(want.ms - q.t) < 1)) return;
  jump(q.t, live);
}
function play() {
  if (!ready) return say('One moment, the video is loading');
  if (S.u > C.total(cut) - 60) place(0);
  yt.playVideo();
  setTimeout(() => !started && !inAd() && say('Tap the video itself once', 5000), 1200);
}
function pause() {
  if (ready) yt.pauseVideo();
}

/**
 * The time now: what the player says, run on smoothly between its reports; after a jump the time we asked for.
 * An ad reports its own running time, sometimes even as "playing": then our place stays where it is.
 */
function readTime(now) {
  if (!ready) return;
  const gap = now - lastRead;
  lastRead = now;
  const g = yt.getCurrentTime() * 1000;
  const st = yt.getPlayerState();
  const runs = base.g >= 0 && g !== base.g && now - base.at < 1500;
  const far = Math.abs(g - S.t) > 1500;
  const ad = () => {
    if (!runs) return;
    if (!inAd()) say('Ad. The video goes on right after it', 120000);
    adAt = now;
  };
  if (g !== base.g) base = { g, at: now };
  if (st === -1 || st === 3) return far ? ad() : undefined;
  if (S.drag || !started) return;
  if (want) {
    // there, or already a little past it when it is playing
    const past = g - want.ms;
    if (past > -180 && past < (playing() ? (now - want.at + 250) * speed : 180) && now - want.at > 60) {
      lastG = g;
      if (!playing()) return;
      want = null;
    } else if (now - want.at > 4000 && !busy()) want = null;
    else return;
  }
  // the page slept while the video went on
  if (far && gap > 1000 && g > S.t && g - S.t < gap * speed + 2000) S.t = g;
  else if (far) {
    // the video itself, but not where we are (moved before it started): go there. Only then, a jump can bring the next ad.
    if ([asked, lastG].some((x) => g > x - 1500 && g < x + 20000)) return jump(S.t);
    return ad();
  }
  adAt = -1e9;
  lastG = g;
  if (!playing()) {
    if (Math.abs(g - S.t) < 40) return;
    S.t = Math.round(g);
  } else S.t = Math.round(g + Math.min(600 * speed, (now - base.at) * (yt.getPlaybackRate() || 1)));
  follow();
}/** The playhead goes along with the video; at the end of a piece on to the next one. */
function follow() {
  const p = cut.parts[S.i];
  const u0 = C.startOf(cut, S.i);
  S.u = u0 + clamp(S.t - p.a, 0, p.b - p.a);
  if (!playing() || S.t < p.b - 25) return;
  const n = cut.parts[S.i + 1];
  if (!n) {
    pause();
    place(C.total(cut));
    jump(p.b);
    return;
  }
  S.i++;
  S.u = u0 + p.b - p.a;
  if (Math.abs(n.a - p.b) > 30) jump(n.a);
}

// ---------------------------------------------------------------- timeline
const cv = $('cv');
const g2 = cv.getContext('2d');
/** The lanes: ruler, pieces, texts, at the bottom the notes. The pieces take what is left. */
const H = { ruler: 26, part: 28, partH: 70, text: 110, textH: 28, note: 20 };
function lanes(h) {
  H.partH = clamp(h - H.part - H.textH - H.note - 13, 44, 110);
  H.text = H.part + H.partH + 6;
}
const CAP = 80; // the buttons before the first and after the last piece
const MORE = { a: 10000, b: 30000 };
let W = 0;
const viewU = () => (S.view == null ? S.u : S.view);
const xOf = (u) => W / 2 + ((u - viewU()) / 1000) * S.pps;
const uAt = (x) => viewU() + ((x - W / 2) / S.pps) * 1000;
const STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
const can = (edge) => !!C.extend(cut, edge, MORE[edge]);

function draw() {
  const dpr = devicePixelRatio || 1;
  const w = cv.clientWidth,
    h = cv.clientHeight;
  if (!w) return;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) (cv.width = Math.round(w * dpr)), (cv.height = Math.round(h * dpr));
  W = w;
  lanes(h);
  g2.setTransform(dpr, 0, 0, dpr, 0, 0);
  g2.fillStyle = '#0e0e10';
  g2.fillRect(0, 0, w, h);
  g2.textBaseline = 'middle';
  const all = C.total(cut);
  // ruler
  const st = STEPS.find((s) => s * S.pps >= 84) || 1200;
  g2.font = "500 11px 'IBM Plex Mono', monospace";
  g2.textAlign = 'left';
  for (let s = Math.max(0, Math.floor(uAt(0) / 1000 / st) * st); s * 1000 < uAt(w); s += st) {
    const x = Math.round(xOf(s * 1000)) + 0.5;
    g2.fillStyle = '#1e1e22';
    g2.fillRect(x, 0, 1, h);
    g2.fillStyle = '#85858c';
    g2.fillText(C.fmt(Math.round(s * 1000), st < 1 ? 1 : 0), x + 5, 13);
  }
  const box = (a, b, y, hh, look, label, at) => {
    const x0 = Math.max(-20, a),
      x1 = Math.min(w + 20, b);
    if (x1 < 0 || x0 > w) return;
    const bw = Math.max(3, x1 - x0);
    const lw = look[3] || 1;
    g2.fillStyle = look[0];
    g2.strokeStyle = look[1];
    g2.lineWidth = lw;
    g2.beginPath();
    g2.roundRect(x0 + lw / 2, y + lw / 2, bw - lw, hh - lw, 3);
    g2.fill();
    g2.stroke();
    if (bw < 26) return;
    g2.save();
    g2.beginPath();
    g2.rect(x0 + 4, y, bw - 8, hh);
    g2.clip();
    g2.fillStyle = look[2];
    g2.fillText(label, Math.max(x0, 0) + at, y + (hh > 40 ? 14 : hh / 2));
    g2.restore();
  };
  // the pieces, close together: the seam between two is the cut
  const secs = (p) => `${((p.b - p.a) / 1000).toFixed(1)} s`;
  let u = 0;
  let picked = null;
  for (const p of cut.parts) {
    const a = xOf(u),
      b = xOf((u += p.b - p.a));
    if (p.id === S.sel) picked = [a, b, secs(p)];
    else box(a + 1, b - 1, H.part, H.partH, ['#1b2548', '#33458c', '#a9b8ee'], secs(p), 9);
  }
  if (picked) box(picked[0] + 1, picked[1] - 1, H.part, H.partH, ['#293a82', '#9db8ff', '#fff', 2], picked[2], 16);
  g2.font = "500 13px 'Schibsted Grotesk', sans-serif";
  for (const e of ['a', 'b']) {
    if (!can(e)) continue;
    const x = e === 'a' ? xOf(0) - CAP : xOf(all) + 8;
    if (x > w || x + CAP < 0) continue;
    g2.lineWidth = 1;
    g2.strokeStyle = '#37373d';
    g2.setLineDash([4, 4]);
    g2.beginPath();
    g2.roundRect(x + 0.5, H.part + 0.5, CAP - 8, H.partH - 1, 3);
    g2.stroke();
    g2.setLineDash([]);
    g2.fillStyle = '#a3a3a9';
    g2.textAlign = 'center';
    g2.fillText(`+ ${MORE[e] / 1000} s`, x + (CAP - 8) / 2, H.part + H.partH / 2);
    g2.textAlign = 'left';
  }
  for (const x of cut.texts) {
    const a = C.inCut(cut, x.t);
    if (a != null) box(xOf(a), xOf(a + x.d), H.text, H.textH, x.id === S.sel ? ['#54397e', '#9db8ff', '#fff', 2] : ['#2f2342', '#5c4483', '#dccff2'], x.text.replace(/\n/g, ' '), x.id === S.sel ? 14 : 8);
  }
  for (const x of cut.notes) {
    const a = C.inCut(cut, x.t);
    if (a == null) continue;
    const px = xOf(a);
    if (px < -160 || px > w) continue;
    g2.fillStyle = x.id === S.sel ? '#ffd778' : '#c9a24a';
    g2.fillRect(px - 0.5, H.part, 1, h - H.part);
    const tw = Math.min(150, g2.measureText(x.text).width + 14);
    g2.beginPath();
    g2.roundRect(px - 0.5, h - H.note - 1, tw, H.note, 2);
    g2.fill();
    g2.save();
    g2.beginPath();
    g2.rect(px, h - H.note - 1, tw - 6, H.note);
    g2.clip();
    g2.fillStyle = '#17120a';
    g2.fillText(x.text, px + 6, h - H.note / 2);
    g2.restore();
  }
  const grips = (a, b, y, hh) => {
    for (const x of [a, b]) {
      g2.fillStyle = '#9db8ff';
      g2.beginPath();
      g2.roundRect(x - 5, y, 10, hh, 3);
      g2.fill();
      g2.fillStyle = '#0c0c0d';
      g2.fillRect(x - 0.75, y + hh / 2 - 7, 1.5, 14);
    }
  };
  if (picked) grips(picked[0], picked[1], H.part, H.partH);
  const tx = cut.texts.find((p) => p.id === S.sel);
  if (tx && C.inCut(cut, tx.t) != null) grips(xOf(C.inCut(cut, tx.t)), xOf(C.inCut(cut, tx.t) + tx.d), H.text, H.textH);
  // the playhead never moves, the cut slides under it
  if (S.drag && S.drag.edge) return;
  const hx = S.view == null ? W / 2 : xOf(S.u);
  g2.fillStyle = '#fff';
  g2.fillRect(hx - 0.75, 0, 1.5, h);
  g2.beginPath();
  g2.moveTo(hx - 6, 0);
  g2.lineTo(hx + 6, 0);
  g2.lineTo(hx, 8);
  g2.fill();
}

/** What lies at a point: { id, kind, edge } (edges of the picked thing first, they are wide). */
function hit(x, y) {
  const near = (a, b) => (Math.min(Math.abs(x - a), Math.abs(x - b)) > 26 ? null : Math.abs(x - a) < Math.abs(x - b) ? 'a' : 'b');
  const h = cv.clientHeight;
  const i = cut.parts.findIndex((q) => q.id === S.sel);
  if (i >= 0 && y > H.part - 6 && y < H.part + H.partH + 6) {
    const a = C.startOf(cut, i);
    const e = near(xOf(a), xOf(a + cut.parts[i].b - cut.parts[i].a));
    if (e) return { id: S.sel, kind: 'part', edge: e };
  }
  const q = cut.texts.find((z) => z.id === S.sel);
  if (q && y >= H.text - 4) {
    const a = C.inCut(cut, q.t);
    const e = a != null && near(xOf(a), xOf(a + q.d));
    if (e) return { id: q.id, kind: 'text', edge: e };
  }
  const n = cut.notes.find((z) => {
    const a = C.inCut(cut, z.t);
    return a != null && x > xOf(a) - 14 && x < xOf(a) + (y > h - 28 ? 120 : 14) && (y < H.ruler || y > h - 28);
  });
  if (n) return { id: n.id, kind: 'note' };
  const u = uAt(x);
  if (y >= H.text - 4) {
    const z = [...cut.texts].reverse().find((k) => C.inCut(cut, k.t) != null && u >= C.inCut(cut, k.t) && u < C.inCut(cut, k.t) + k.d);
    return z ? { id: z.id, kind: 'text' } : null;
  }
  if (y < H.part - 4) return null;
  const all = C.total(cut);
  if (u >= 0 && u < all) return { id: C.at(cut, u).p.id, kind: 'part' };
  if (u < 0 && x > xOf(0) - CAP && can('a')) return { kind: 'more', edge2: 'a' };
  if (u >= all && x < xOf(all) + CAP + 8 && can('b')) return { kind: 'more', edge2: 'b' };
  return null;
}
function more(edge) {
  const next = C.extend(cut, edge, MORE[edge]);
  if (next) change(next, edge === 'a' ? S.u + C.total(next) - C.total(cut) : S.u);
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
  S.view = null;
  S.drag = { id: e.pointerId, x0: p.x, u0: S.u, hit: h, moved: false, was: playing(), v: 0, lx: p.x, lt: performance.now(), before: cut };
  if (h && (h.edge || (h.id && h.id === S.sel && h.kind !== 'part'))) {
    S.drag.edge = h.edge || 'move';
    const it = [...cut.parts, ...cut.texts, ...cut.notes].find((q) => q.id === h.id);
    // a piece: the moment of the video at that edge; texts and notes: their place in the cut
    S.drag.from = h.kind === 'part' ? it[h.edge] : C.inCut(cut, it.t) + (h.edge === 'b' ? it.d : 0);
    S.view = S.drag.view = S.u;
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
    if (d.was) pause();
  }
  const now = performance.now();
  const dt = ((f.x - d.x0) / S.pps) * 1000;
  if (d.edge) {
    const id = d.hit.id;
    if (d.hit.kind === 'part') {
      cut = C.trim(d.before, id, d.edge, d.from + dt);
      const p = cut.parts.find((q) => q.id === id);
      // the left edge follows the finger, what comes after it stands still
      if (d.edge === 'a') S.view = d.view + C.total(cut) - C.total(d.before);
      jump(d.edge === 'a' ? p.a : p.b, true);
      return;
    }
    const u = clamp(d.from + dt, 0, C.total(cut) - 1);
    const t = C.at(cut, u).t;
    if (d.hit.kind === 'note') cut = { ...d.before, notes: d.before.notes.map((q) => (q.id === id ? { ...q, t } : q)) };
    else
      cut = {
        ...d.before,
        texts: d.before.texts.map((q) => {
          if (q.id !== id) return q;
          if (d.edge === 'move') return { ...q, t };
          const a = C.inCut(d.before, q.t);
          if (d.edge === 'b') return { ...q, d: Math.round(Math.max(300, u - a)) };
          const b = Math.min(u, a + q.d - 300);
          return { ...q, t: C.at(cut, b).t, d: Math.round(a + q.d - b) };
        }),
      };
    jump(t, true);
  } else {
    if (now - d.lt > 4) {
      d.v = 0.7 * d.v + (0.3 * (f.x - d.lx)) / (now - d.lt);
      d.lx = f.x;
      d.lt = now;
    }
    place(d.u0 - dt, true);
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
    if (S.drag && id !== undefined) Object.assign(S.drag, { id, x0: fingers.get(id).x, u0: S.u, v: 0 });
    else if (!fingers.size) S.drag = null;
    keep();
    return;
  }
  const d = S.drag;
  if (!d || d.id !== e.pointerId) return;
  S.drag = null;
  if (d.edge) {
    const from = S.view;
    S.view = null;
    if (!d.moved) return d.hit.kind !== 'part' && !d.hit.edge ? edit(d.hit.id) : undefined;
    const next = cut;
    cut = d.before;
    let to = S.u;
    if (d.hit.kind === 'part') {
      const i = next.parts.findIndex((q) => q.id === d.hit.id);
      to = C.startOf(next, i + (d.edge === 'b' ? 1 : 0));
    } else {
      const q = [...next.texts, ...next.notes].find((z) => z.id === d.hit.id);
      to = C.inCut(next, q.t) ?? S.u;
    }
    change(next, to);
    settle(from, S.u);
    return;
  }
  if (!d.moved) {
    // a tap: pick what is there; on the ruler or beside it go there
    if (d.hit && d.hit.kind === 'more') more(d.hit.edge2);
    else if (d.hit) {
      S.sel = S.sel === d.hit.id ? null : d.hit.id;
      render();
    } else {
      const was = S.u;
      S.sel = null;
      render();
      place(uAt(f.x));
      settle(was, S.u);
    }
    return;
  }
  // let go while moving: it glides on
  let v = performance.now() - d.lt < 60 ? d.v : 0;
  if (Math.abs(v) < 0.25) return place(S.u), keep();
  let last = performance.now();
  const run = (n) => {
    const dt = Math.min(40, n - last);
    last = n;
    v *= Math.exp(-dt / 260);
    place(S.u - ((v * dt) / S.pps) * 1000, true);
    if (Math.abs(v) > 0.02) glide = requestAnimationFrame(run);
    else place(S.u), keep();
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
/** The whole cut on the screen. */
function fit() {
  const all = C.total(cut);
  S.pps = clamp((W / 2 - 24) / (Math.max(S.u, all - S.u, 1000) / 1000), PPS_MIN, PPS_MAX);
  keep();
}

// ---------------------------------------------------------------- cutting
const piece = () => cut.parts.find((p) => p.id === S.sel);
const apply = (r, why) => (r ? change(r.cut, r.u) : say(why));
function split() {
  const r = C.split(cut, S.u);
  if (r) S.sel = null;
  apply(r, 'There is a cut already');
}
function remove() {
  const mark = [...cut.texts, ...cut.notes].find((x) => x.id === S.sel);
  if (mark) return change(C.dropMark(cut, mark.id));
  apply(C.remove(cut, S.sel || C.at(cut, S.u).p.id), 'That is the only piece');
}
const side = (s) => apply(C.removeSide(cut, S.u, s), 'Nothing there');
const move = (by) => piece() && apply(C.move(cut, S.sel, by), by < 0 ? 'It is the first one' : 'It is the last one');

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
    if (!v) return change(C.dropMark(cut, id));
    const put = (l) => l.map((x) => (x.id === id ? { ...x, text: v } : x));
    if (v !== it.text) change({ ...cut, texts: put(cut.texts), notes: put(cut.notes) });
  };
  onOutside = done;
  sheet({
    title: text ? 'Text' : 'Note',
    text: it.text,
    buttons: [{ label: 'Delete', left: true, run: () => (closeSheet(), (S.sel = null), change(C.dropMark(cut, id))) }, { label: 'Done', main: true, id: 'shDone', run: done }],
  });
}
function add(kind) {
  pause();
  const t = C.at(cut, Math.min(S.u, C.total(cut) - 1)).t;
  const done = () => {
    const v = $('shText').value.trim();
    closeSheet();
    if (!v) return;
    const it = { id: C.uid(), t, text: v, ...(kind === 'texts' ? { d: 2000 } : {}) };
    S.sel = it.id;
    change({ ...cut, [kind]: [...cut[kind], it] });
  };
  onOutside = done;
  sheet({ title: kind === 'texts' ? 'New text' : 'New note', text: '', ph: kind === 'texts' ? 'What should stand there?' : 'Money sound here, zoom on the face …', buttons: [{ label: 'Cancel', run: closeSheet }, { label: 'Add', main: true, id: 'shDone', run: done }] });
}
function askTime() {
  pause();
  const go = () => {
    const t = C.parseTime($('shText').value);
    if (t == null) return ($('shMsg').textContent = 'Like 0:12 or 1:02.5');
    closeSheet();
    place(t);
  };
  onOutside = closeSheet;
  sheet({ title: 'Go to', text: C.fmt(S.u, 1), mode: 'time', buttons: [{ label: 'Cancel', run: closeSheet }, { label: 'Go', main: true, id: 'shDone', run: go }] });
  $('shText').select();
}
function send() {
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
    title: `${cut.parts.length} piece${cut.parts.length > 1 ? 's' : ''}, ${C.fmt(C.total(cut), 1)}`,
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
function render() {
  head();
  $('undo').disabled = !undo.length;
  $('redo').disabled = !redo.length;
  const p = piece();
  // the order only matters for a picked piece next to others
  $('earlier').hidden = $('later').hidden = !p || cut.parts.length < 2;
  $('earlier').disabled = cut.parts[0] === p;
  $('later').disabled = cut.parts[cut.parts.length - 1] === p;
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
let shownL = '';
let adMsg = false;
function frame(now) {
  if (cut && !$('edit').hidden) {
    readTime(now);
    draw();
    drawPlay();
    if (adMsg !== inAd()) (adMsg = inAd()) || say('');
    const t = C.fmt(S.u, 1);
    if (t !== shownT) $('now').textContent = shownT = t;
    const l = C.fmt(C.total(cut), 1);
    if (l !== shownL) $('all').textContent = shownL = l;
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// ---------------------------------------------------------------- the two screens
function open(c) {
  // cuts from the first version kept a place in the video and could be without a piece
  cut = c.v === 2 ? c : { ...c, v: 2, at: 0, parts: c.parts.length ? c.parts : [{ id: C.uid(), a: c.at || 0, b: (c.at || 0) + C.FIRST_LEN }] };
  undo = [];
  redo = [];
  const u = clamp(cut.at || 0, 0, C.total(cut));
  const q = C.at(cut, u);
  want = null;
  Object.assign(S, { u, i: q.i, t: q.t, pps: clamp(cut.pps || 14, PPS_MIN, PPS_MAX), sel: null, drag: null, view: null });
  $('home').hidden = true;
  $('edit').hidden = false;
  keep();
  render();
  openPlayer(cut.video, S.t);
}
function home() {
  if (cut) {
    keep();
    store();
    // a plain link opened and left again without doing anything: nothing to keep
    if (cut.updated === cut.created && !cut.name && cut.parts.length < 2) (all = all.filter((c) => c.id !== cut.id)), store();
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
      b.append(Object.assign(document.createElement('img'), { src: `https://i.ytimg.com/vi/${c.video}/mqdefault.jpg`, alt: '' }), Object.assign(document.createElement('b'), { textContent: nameOf(c) }), Object.assign(document.createElement('span'), { textContent: `${C.fmt(C.total(c), 0)}${c.sent ? ', sent' : ''}` }));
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
  // a cut that was sent from here
  const back = /^\s*Hookset cut \d/.test(text) && C.fromText(text);
  if (back && back.parts.length) return open({ ...back, id: C.uid() });
  const r = C.readLink(text);
  if (r.error) return ($('homeMsg').textContent = r.error);
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  open(C.newCut(r));
  if (!r.parts.length) return;
  // scenes: all of them on the screen
  requestAnimationFrame(() => cut && (draw(), fit()));
  if (r.left) say(`${r.left} scene${r.left > 1 ? 's are' : ' is'} from another video and left out`, 9000);
}
function linkTyped() {
  const on = !!$('link').value.trim();
  $('go').hidden = !on;
  $('paste').hidden = on;
}

// ---------------------------------------------------------------- buttons
$('link').addEventListener('input', linkTyped);
// pasting opens it at once; read here, because the field itself drops the line breaks
document.addEventListener('paste', (e) => {
  const text = e.clipboardData && e.clipboardData.getData('text/plain');
  if (cut || !text || C.readLink(text).error) return;
  e.preventDefault();
  openLink(text);
});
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
$('time').onclick = askTime;
$('speed').onclick = () => setSpeed(SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]);
setSpeed(speed);
$('split').onclick = split;
$('remove').onclick = remove;
$('left').onclick = () => side('left');
$('right').onclick = () => side('right');
$('earlier').onclick = () => move(-1);
$('later').onclick = () => move(1);
$('addText').onclick = () => add('texts');
$('addNote').onclick = () => add('notes');
$('zin').onclick = () => zoom(1.6);
$('zout').onclick = () => zoom(1 / 1.6);
$('fit').onclick = fit;
for (const b of document.querySelectorAll('[data-step]')) {
  let t1, t2;
  const go = () => place(S.u + Number(b.dataset.step));
  const off = () => (clearTimeout(t1), clearInterval(t2));
  b.addEventListener('pointerdown', () => {
    off();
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
  const k = { ' ': () => $('play').onclick(), s: split, q: () => side('left'), w: () => side('right'), Delete: remove, Backspace: remove, ArrowLeft: () => place(S.u - (e.shiftKey ? 1000 : 100)), ArrowRight: () => place(S.u + (e.shiftKey ? 1000 : 100)) }[e.key];
  if (k) (e.preventDefault(), k());
});

const given = new URLSearchParams(location.search).get('url');
if (given) (history.replaceState(null, '', location.pathname), openLink(given));
if (!cut) home();
// read-only view for tests
window.__cut = { get cut() { return cut; }, S, get yt() { return yt; }, get started() { return started; } };
