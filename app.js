// The cut page: YouTube's own player on top, below it the cut itself: pieces without gaps that slide under a fixed playhead.
// Everything stays in this browser (localStorage); "Send to PC" hands a small text file to the share sheet.
import * as C from './core.mjs?v=6';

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
function step(from, to, name) {
  if (!from.length) return say(`Nothing to ${name.toLowerCase()}`);
  S.gone = null;
  to.push({ cut, u: S.u });
  const s = from.pop();
  cut = { ...s.cut, title: cut.title, channel: cut.channel, dur: cut.dur, updated: Date.now(), sent: 0 };
  settled(s.u);
  say(name, 1200);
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
  for (const b of document.querySelectorAll('[data-act="speed"]')) (b.firstChild.textContent = `${v}×`), b.classList.toggle('on', v !== 1);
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
}
/** The playhead goes along with the video; at the end of a piece on to the next one. */
function follow() {
  const p = cut.parts[S.i];
  const u0 = C.startOf(cut, S.i);
  // the piece he picked is behind him: what the buttons do counts for the one on the picture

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

// ---------------------------------------------------------------- what he set up
const SET_KEY = 'hookset-cut-set';
const SET0 = {
  twice: 'before',
  hold: 'after',
  cutSide: ['text', 'note', 'undo', 'redo', 'delete'],
  playSide: ['prev', 'next', 'back', 'on', 'speed'],
  swap: false,
  magnet: true,
  pinch: true,
};
let set = { ...SET0 };
try {
  set = { ...SET0, ...JSON.parse(localStorage.getItem(SET_KEY) || '{}') };
} catch {}

// ---------------------------------------------------------------- timeline
const cv = $('cv');
const g2 = cv.getContext('2d');
/** The lanes: ruler, pieces, texts, at the bottom the notes. Texts and notes take room only when there are some. */
const H = { ruler: 22, part: 24, partH: 70, text: 0, textH: 26, note: 20 };
function lanes(h) {
  const t = cut.texts.length ? H.textH + 6 : 0,
    n = cut.notes.length ? H.note + 4 : 0;
  H.partH = clamp(h - H.part - t - n - 6, 40, 120);
  H.text = t ? H.part + H.partH + 6 : 1e6;
}
const CAP = 76; // the buttons before the first and after the last piece
const MORE = { a: 10000, b: 30000 };
const NEAR = 46; // close up (px per second)
let W = 0;
const viewU = () => (S.view == null ? S.u : S.view);
const xOf = (u) => W / 2 + ((u - viewU()) / 1000) * S.pps;
const uAt = (x) => viewU() + ((x - W / 2) / S.pps) * 1000;
const STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
const can = (edge) => !!C.extend(cut, edge, MORE[edge]);

/** The magnet: the cut within px of u, else u itself. */
function snapU(u, px) {
  if (!set.magnet) return u;
  const s = C.nearSeam(cut, u);
  return (Math.abs(s - u) / 1000) * S.pps <= px ? s : u;
}
const onSeam = () => C.seams(cut).some((s) => Math.abs(s - S.u) < 1);

const COL = { piece: ['#1a2342', '#2c3b78', '#9aa9de'], here: ['#24336c', '#5570d6', '#dbe4ff'], picked: ['#2c3f8c', '#9db8ff', '#fff', 2] };
const RED = '#e5484d';
function sized(c) {
  const dpr = devicePixelRatio || 1;
  const w = c.clientWidth,
    h = c.clientHeight;
  if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) (c.width = Math.round(w * dpr)), (c.height = Math.round(h * dpr));
  return { w, h, dpr };
}
function draw() {
  const { w, h, dpr } = sized(cv);
  if (!w) return;
  W = w;
  lanes(h);
  g2.setTransform(dpr, 0, 0, dpr, 0, 0);
  g2.fillStyle = '#0c0c0d';
  g2.fillRect(0, 0, w, h);
  g2.textBaseline = 'middle';
  const all = C.total(cut);
  // what was just taken out closes up in front of his eyes
  let gone = 0;
  if (S.gone) {
    const k = (performance.now() - S.gone.t0) / 240;
    if (k >= 1) S.gone = null;
    else gone = ((S.gone.len / 1000) * S.pps) * (1 - k) ** 3;
  }
  const at = (u) => xOf(u) + (S.gone && u >= S.gone.at - 0.5 ? gone : 0);
  // ruler
  const st = STEPS.find((s) => s * S.pps >= 90) || 1200;
  g2.font = "500 11px 'IBM Plex Mono', monospace";
  g2.textAlign = 'left';
  for (let s = Math.max(0, Math.floor(uAt(0) / 1000 / st) * st); s * 1000 < Math.min(uAt(w), all + 1); s += st) {
    const x = Math.round(xOf(s * 1000)) + 0.5;
    g2.fillStyle = '#33333a';
    g2.fillRect(x, 6, 1, H.part - 10);
    g2.fillStyle = '#77777f';
    g2.fillText(C.fmt(Math.round(s * 1000), st < 1 ? 1 : 0), x + 5, 12);
  }
  const box = (a, b, y, hh, look, label, pad) => {
    const x0 = Math.max(-20, a),
      x1 = Math.min(w + 20, b);
    if (x1 < 0 || x0 > w) return;
    const bw = Math.max(3, x1 - x0);
    const lw = look[3] || 1;
    g2.fillStyle = look[0];
    g2.strokeStyle = look[1];
    g2.lineWidth = lw;
    g2.beginPath();
    g2.roundRect(x0 + lw / 2, y + lw / 2, bw - lw, hh - lw, 4);
    g2.fill();
    g2.stroke();
    if (bw < 30) return;
    g2.save();
    g2.beginPath();
    g2.rect(x0 + 4, y, bw - 8, hh);
    g2.clip();
    g2.fillStyle = look[2];
    g2.fillText(label, Math.max(x0, 0) + pad, y + (hh > 36 ? hh - 13 : hh / 2));
    g2.restore();
  };
  // the pieces, close together: the seam between two is the cut
  const secs = (p) => `${((p.b - p.a) / 1000).toFixed(1)} s`;
  let u = 0;
  let picked = null;
  const carry = S.drag && S.drag.carry;
  cut.parts.forEach((p, i) => {
    const a = at(u),
      b = a + ((p.b - p.a) / 1000) * S.pps;
    u += p.b - p.a;
    if (p.id === S.sel && !carry) picked = [a, b, secs(p)];
    else {
      g2.globalAlpha = carry && carry.id === p.id ? 0.25 : 1;
      box(a + 1.5, b - 1.5, H.part, H.partH, i === S.i && !carry ? COL.here : COL.piece, secs(p), 10);
      g2.globalAlpha = 1;
    }
  });
  if (picked) box(picked[0] + 1, picked[1] - 1, H.part, H.partH, COL.picked, picked[2], 18);
  if (gone > 2) {
    const x = xOf(S.gone.at);
    g2.fillStyle = 'rgb(229 72 77 / 0.55)';
    g2.beginPath();
    g2.roundRect(x + 1, H.part, gone - 2, H.partH, 4);
    g2.fill();
  }
  // what the button under his finger would take out
  if (S.doom) {
    const a = Math.max(-4, xOf(S.doom[0])),
      b = Math.min(w + 4, xOf(S.doom[1]));
    if (b > a) {
      g2.fillStyle = 'rgb(229 72 77 / 0.38)';
      g2.fillRect(a, H.part, b - a, H.partH);
      g2.fillStyle = RED;
      g2.fillRect(a, H.part + H.partH - 3, b - a, 3);
    }
  }
  g2.font = "500 13px 'Schibsted Grotesk', sans-serif";
  if (!carry)
    for (const e of ['a', 'b']) {
      if (!can(e)) continue;
      const x = e === 'a' ? xOf(0) - CAP : at(all) + 8;
      if (x > w || x + CAP < 0) continue;
      g2.lineWidth = 1;
      g2.strokeStyle = '#303036';
      g2.setLineDash([3, 4]);
      g2.beginPath();
      g2.roundRect(x + 0.5, H.part + 0.5, CAP - 8, H.partH - 1, 4);
      g2.stroke();
      g2.setLineDash([]);
      g2.fillStyle = '#8c8c94';
      g2.textAlign = 'center';
      g2.fillText(`+ ${MORE[e] / 1000} s`, x + (CAP - 8) / 2, H.part + H.partH / 2);
      g2.textAlign = 'left';
    }
  for (const x of cut.texts) {
    const a = C.inCut(cut, x.t);
    const sel = x.id === S.sel;
    if (a != null) box(at(a), at(a) + (x.d / 1000) * S.pps, H.text, H.textH, sel ? ['#54397e', '#9db8ff', '#fff', 2] : ['#2a2039', '#4d3a6d', '#d3c5ea'], x.text.replace(/\n/g, ' '), sel ? 14 : 8);
  }
  for (const x of cut.notes) {
    const a = C.inCut(cut, x.t);
    if (a == null) continue;
    const px = at(a);
    if (px < -160 || px > w) continue;
    g2.fillStyle = x.id === S.sel ? '#ffd778' : '#b8944a';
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
      g2.roundRect(x - 6, y, 12, hh, 4);
      g2.fill();
      g2.fillStyle = '#0c0c0d';
      g2.fillRect(x - 0.75, y + hh / 2 - 8, 1.5, 16);
    }
  };
  if (picked && !S.gone) grips(picked[0], picked[1], H.part, H.partH);
  const tx = cut.texts.find((p) => p.id === S.sel);
  if (tx && C.inCut(cut, tx.t) != null) grips(xOf(C.inCut(cut, tx.t)), xOf(C.inCut(cut, tx.t) + tx.d), H.text, H.textH);
  // a piece in his hand: where it would go
  if (carry) {
    const p = cut.parts.find((q) => q.id === carry.id);
    const x = xOf(C.seams(cut)[carry.slot]);
    g2.fillStyle = '#9db8ff';
    g2.fillRect(x - 2, H.part - 5, 4, H.partH + 10);
    const bw = clamp(((p.b - p.a) / 1000) * S.pps, 60, 220);
    g2.font = "500 11px 'IBM Plex Mono', monospace";
    g2.shadowColor = 'rgb(0 0 0 / 0.7)';
    g2.shadowBlur = 16;
    box(carry.x - bw / 2, carry.x + bw / 2, H.part - 8, H.partH, COL.picked, secs(p), 12);
    g2.shadowBlur = 0;
    return;
  }
  // the playhead never moves, the cut slides under it; on a cut it lights up
  if (S.drag && S.drag.edge) return;
  const hx = S.view == null ? W / 2 : xOf(S.u);
  const on = onSeam();
  g2.fillStyle = on ? '#9db8ff' : '#fff';
  const pw = on ? 3 : 1.5;
  g2.fillRect(hx - pw / 2, 4, pw, h - 4);
  g2.beginPath();
  g2.roundRect(hx - 6, 0, 12, 12, on ? 6 : 3);
  g2.fill();
}

// the whole cut in one thin bar: where he is, tap or drag = go there
const ov = $('ov');
const g3 = ov.getContext('2d');
function drawAll() {
  const { w, h, dpr } = sized(ov);
  if (!w) return;
  g3.setTransform(dpr, 0, 0, dpr, 0, 0);
  g3.clearRect(0, 0, w, h);
  const all = C.total(cut);
  const k = w / all;
  let u = 0;
  cut.parts.forEach((p, i) => {
    const a = u * k,
      b = (u += p.b - p.a) * k;
    g3.fillStyle = i === S.i ? '#5570d6' : '#2c3b78';
    g3.beginPath();
    g3.roundRect(a + (i ? 1 : 0), h / 2 - 4, Math.max(1.5, b - a - (i ? 1 : 0)), 8, 2);
    g3.fill();
  });
  if (S.doom) {
    g3.fillStyle = RED;
    g3.fillRect(S.doom[0] * k, h / 2 - 4, Math.max(2, (S.doom[1] - S.doom[0]) * k), 8);
  }
  for (const x of cut.notes) {
    const a = C.inCut(cut, x.t);
    if (a == null) continue;
    g3.fillStyle = '#d9b056';
    g3.fillRect(a * k - 1, h / 2 - 9, 2, 4);
  }
  g3.fillStyle = '#fff';
  g3.beginPath();
  g3.roundRect(clamp(S.u * k, 2, w - 2) - 2, h / 2 - 10, 4, 20, 2);
  g3.fill();
}
{
  let on = null;
  const go = (e) => {
    const r = ov.getBoundingClientRect();
    const all = C.total(cut);
    const u = clamp((e.clientX - r.left) / r.width, 0, 1) * all;
    const s = C.nearSeam(cut, u);
    place(set.magnet && (Math.abs(s - u) / all) * r.width < 7 ? s : u, e.type !== 'pointerup');
  };
  ov.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (on != null) return;
    ov.setPointerCapture(e.pointerId);
    on = e.pointerId;
    S.was = playing();
    if (S.was) pause();
    go(e);
  });
  ov.addEventListener('pointermove', (e) => e.pointerId === on && go(e));
  for (const k of ['pointerup', 'pointercancel']) ov.addEventListener(k, (e) => e.pointerId === on && ((on = null), go(e), keep()));
}

/** What lies at a point: { id, kind, edge } (edges of the picked thing first, they are wide). */
function hit(x, y) {
  const near = (a, b) => (Math.min(Math.abs(x - a), Math.abs(x - b)) > 24 ? null : Math.abs(x - a) < Math.abs(x - b) ? 'a' : 'b');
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
let many = null; // several fingers: { n, t0, moved } - a short tap of two = undo, of three = redo
let glide = 0;
let carryT = 0;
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
  clearTimeout(carryT);
  const p = local(e);
  fingers.set(e.pointerId, { ...p, x0: p.x, y0: p.y, pen: e.pointerType === 'pen' });
  if (fingers.size >= 2) {
    if (S.drag && (S.drag.edge || S.drag.carry)) return;
    many = { n: fingers.size, t0: many ? many.t0 : performance.now(), moved: many ? many.moved : !!(S.drag && S.drag.moved) };
    const [a, b] = [...fingers.values()];
    // it takes a real pinch: two fingers that only rest there change nothing
    if (fingers.size === 2) pinch = { d: Math.max(30, Math.hypot(a.x - b.x, a.y - b.y)), pps: S.pps, on: false };
    if (S.drag) S.drag.moved = true;
    return;
  }
  many = null;
  const h = hit(p.x, p.y);
  S.view = null;
  S.drag = { id: e.pointerId, x0: p.x, u0: S.u, hit: h, moved: false, was: playing(), v: 0, lx: p.x, lt: performance.now(), before: cut };
  if (h && (h.edge || (h.id && h.id === S.sel && h.kind !== 'part'))) {
    S.drag.edge = h.edge || 'move';
    const it = [...cut.parts, ...cut.texts, ...cut.notes].find((q) => q.id === h.id);
    // a piece: the moment of the video at that edge; texts and notes: their place in the cut
    S.drag.from = h.kind === 'part' ? it[h.edge] : C.inCut(cut, it.t) + (h.edge === 'b' ? it.d : 0);
    S.view = S.drag.view = S.u;
  } else if (h && h.kind === 'part' && cut.parts.length > 1)
    // held: the piece comes along to another place
    carryT = setTimeout(() => {
      const d = S.drag;
      if (!d || d.moved || fingers.size !== 1) return;
      if (d.was) pause();
      S.view = S.u;
      d.moved = true;
      d.carry = { id: h.id, x: d.lx, slot: cut.parts.findIndex((q) => q.id === h.id) };
    }, 420);
});
cv.addEventListener('pointermove', (e) => {
  const f = fingers.get(e.pointerId);
  if (!f) return;
  Object.assign(f, local(e));
  if (many && Math.hypot(f.x - f.x0, f.y - f.y0) > 12) many.moved = true;
  if (pinch && fingers.size >= 2) {
    const [a, b] = [...fingers.values()];
    const d = Math.max(30, Math.hypot(a.x - b.x, a.y - b.y));
    if (!pinch.on && set.pinch && Math.abs(d - pinch.d) > 36) pinch = { on: true, d, pps: S.pps };
    if (pinch.on) S.pps = clamp((pinch.pps * d) / pinch.d, PPS_MIN, PPS_MAX);
    return;
  }
  const d = S.drag;
  if (!d || d.id !== e.pointerId) return;
  if (d.carry) {
    d.carry.x = f.x;
    const u = uAt(f.x);
    d.carry.slot = C.seams(cut).reduce((n, s, i, l) => (Math.abs(s - u) < Math.abs(l[n] - u) ? i : n), 0);
    // at the sides the timeline goes on
    d.carry.push = f.x < 50 ? -1 : f.x > W - 50 ? 1 : 0;
    return;
  }
  if (!d.moved) {
    if (Math.abs(f.x - d.x0) < 6) return;
    clearTimeout(carryT);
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
    const u = clamp(snapU(d.from + dt, 8), 0, C.total(cut) - 1);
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
    place(snapU(d.u0 - dt, 12), true);
  }
});
const lift = (e) => {
  const f = fingers.get(e.pointerId);
  if (!f) return;
  clearTimeout(carryT);
  fingers.delete(e.pointerId);
  if (many) {
    if (fingers.size) return;
    const m = many;
    many = pinch = null;
    S.drag = null;
    if (!m.moved && performance.now() - m.t0 < 380 && e.type === 'pointerup') m.n === 2 ? step(undo, redo, 'Undo') : step(redo, undo, 'Redo');
    place(S.u);
    keep();
    return;
  }
  const d = S.drag;
  if (!d || d.id !== e.pointerId) return;
  S.drag = null;
  if (d.carry) {
    const from = S.view;
    S.view = null;
    const r = C.moveTo(cut, d.carry.id, d.carry.slot);
    if (r) change(r.cut, r.u), settle(from, S.u);
    else settle(from, S.u);
    return;
  }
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
      // the piece stays in his hand: the playhead on its last picture, not on the next piece
      if (d.edge === 'b') to -= 1;
    } else {
      const q = [...next.texts, ...next.notes].find((z) => z.id === d.hit.id);
      to = C.inCut(next, q.t) ?? S.u;
    }
    change(next, to);
    settle(from, S.u);
    return;
  }
  if (!d.moved) {
    // a tap: go there (a cut close by catches it); a piece, text or note is picked with it
    const was = S.u;
    if (d.hit && d.hit.kind === 'more') return more(d.hit.edge2);
    if (d.hit && d.hit.kind !== 'part') S.sel = S.sel === d.hit.id ? null : d.hit.id;
    else {
      let u = snapU(uAt(f.x), 20);
      place(u);
      if (d.hit) {
        // the cut at its end belongs to the next piece: stay on the one he touched
        if (cut.parts[S.i].id !== d.hit.id && C.at(cut, Math.max(0, u - 1)).p.id === d.hit.id && u > 0) place(u - 1);
        S.sel = cut.parts[S.i].id === d.hit.id ? d.hit.id : null;
      } else S.sel = null;
      settle(was, S.u);
    }
    render();
    return;
  }
  // let go while moving: it glides on and comes to rest on a cut when one is close
  const rest = () => {
    const was = S.u,
      to = snapU(S.u, 26);
    place(to);
    if (Math.abs(to - was) > 1) settle(was, to);
    keep();
  };
  let v = performance.now() - d.lt < 60 ? d.v : 0;
  if (Math.abs(v) < 0.25) return rest();
  let last = performance.now();
  let u = S.u;
  const run = (n) => {
    const dt = Math.min(40, n - last);
    last = n;
    v *= Math.exp(-dt / 260);
    u = clamp(u - ((v * dt) / S.pps) * 1000, 0, C.total(cut));
    if (Math.abs(v) < 0.35 && snapU(u, 22) !== u) return place(u, true), rest();
    place(u, true);
    if (Math.abs(v) > 0.02) glide = requestAnimationFrame(run);
    else rest();
  };
  glide = requestAnimationFrame(run);
};
cv.addEventListener('pointerup', lift);
cv.addEventListener('pointercancel', lift);
cv.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (e.ctrlKey) S.pps = clamp(S.pps * Math.exp(-e.deltaY / 400), PPS_MIN, PPS_MAX);
  else place(S.u + (((Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) * 0.8) / S.pps) * 1000, true);
}, { passive: false });

/** Slide the view from one time to another (after an edge was dragged / a tap): you see where you went. */
function settle(from, to) {
  const t0 = performance.now();
  const run = (n) => {
    const k = Math.min(1, Math.max(0, (n - t0) / 180));
    S.view = k < 1 && !S.drag ? from + (to - from) * (1 - (1 - k) ** 3) : null;
    if (S.view != null) requestAnimationFrame(run);
  };
  S.view = from;
  requestAnimationFrame(run);
}
/** The zoom that shows the whole cut. */
const whole = () => clamp((W / 2 - 24) / (Math.max(S.u, C.total(cut) - S.u, 1000) / 1000), PPS_MIN, NEAR);
const closeUp = () => S.pps > Math.max(whole() * 1.5, 24);
/** One button: the whole cut or close up. */
function zoomTo(to) {
  const from = S.pps,
    t0 = performance.now();
  const run = (n) => {
    const k = Math.min(1, Math.max(0, (n - t0) / 200));
    S.pps = from * (to / from) ** (1 - (1 - k) ** 3);
    if (k < 1) requestAnimationFrame(run);
    else keep(), render();
  };
  requestAnimationFrame(run);
}

// ---------------------------------------------------------------- what the buttons do
const piece = () => cut.parts.find((p) => p.id === S.sel);
const mark = () => [...cut.texts, ...cut.notes].find((x) => x.id === S.sel);
const secsOf = (ms) => `${(ms / 1000).toFixed(1)} s`;
/** An edit that takes something out; late = how far it has played since the finger came down. */
function out(r, why, late = 0) {
  if (!r) return say(why);
  const len = C.total(cut) - C.total(r.cut);
  S.sel = null;
  change(r.cut, r.u + late);
  if (len > 0) S.gone = { at: r.u, len, t0: performance.now() };
  say(`${secsOf(len)} out`);
}
const span = (i) => [C.startOf(cut, i), C.startOf(cut, i + 1)];
const I = {
  cut: 'M6 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM20 4 8.2 15.8M14.4 14.5 20 20M8.2 8.2 12 12',
  delete: 'M4 7h16M9 7V4h6v3M6.5 7l1 13h9l1-13M10 11v5M14 11v5',
  before: 'M13 3v18M17 7h4v10h-4M3.5 9.5l5 5M8.5 9.5l-5 5',
  after: 'M11 3v18M7 7H3v10h4M15.5 9.5l5 5M20.5 9.5l-5 5',
  undo: 'M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3',
  redo: 'M15 14l5-5-5-5M20 9H10a6 6 0 0 0 0 12h3',
  text: 'M5 7V5h14v2M12 5v14M9 19h6',
  note: 'M6 21V4h12l-3 4.5 3 4.5H6',
  prev: 'M5 5v14M19 5.5 9 12l10 6.5z',
  next: 'M19 5v14M5 5.5 15 12 5 18.5z',
  back: 'M4.5 4v5h5M5 9a8 8 0 1 1-1 5',
  on: 'M19.5 4v5h-5M19 9a8 8 0 1 0 1 5',
};
/** Every action: its name, what it would take out (shown in red while the finger is down), what it does at u. */
const ACT = {
  cut: {
    name: 'Cut',
    run: (u) => {
      const r = C.split(cut, u);
      if (!r) return say('There is a cut already'), false;
      S.sel = null;
      change(r.cut, S.u);
      return true;
    },
  },
  before: { name: 'Remove the part before', label: 'Before', takes: (u) => C.sideSpan(cut, u, 'left'), run: (u) => out(C.removeSide(cut, u, 'left'), 'Nothing before it', playing() ? Math.max(0, S.u - u) : 0) },
  after: { name: 'Remove the part after', label: 'After', takes: (u) => C.sideSpan(cut, u, 'right'), run: (u) => out(C.removeSide(cut, u, 'right'), 'Nothing after it') },
  delete: {
    name: 'Delete the piece',
    label: 'Delete',
    takes: () => (mark() ? null : span(S.i)),
    run: () => {
      const m = mark();
      if (m) return change(C.dropMark(cut, m.id));
      out(C.remove(cut, cut.parts[S.i].id), 'That is the only piece');
    },
  },
  undo: { name: 'Undo', off: () => !undo.length, run: () => step(undo, redo, 'Undo') },
  redo: { name: 'Redo', off: () => !redo.length, run: () => step(redo, undo, 'Redo') },
  text: { name: 'New text', label: 'Text', run: () => add('texts') },
  note: { name: 'New note', label: 'Note', run: () => add('notes') },
  prev: { name: 'Previous cut', label: 'Prev cut', again: true, run: () => toSeam(-1) },
  next: { name: 'Next cut', label: 'Next cut', again: true, run: () => toSeam(1) },
  back: { name: '5 seconds back', label: '−5 s', again: true, run: () => place(S.u - 5000) },
  on: { name: '5 seconds on', label: '+5 s', again: true, run: () => place(S.u + 5000) },
  play: { name: 'Play', run: () => (playing() || busy() ? pause() : play()) },
  speed: { name: 'Speed', run: () => setSpeed(SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]) },
  none: { name: 'Nothing', run: () => {} },
};
const SIDE = ['delete', 'undo', 'redo', 'before', 'after', 'text', 'note', 'prev', 'next', 'back', 'on', 'speed', 'none'];
const GESTURE = ['before', 'after', 'delete', 'undo', 'play', 'text', 'note', 'none'];

/** To the cut before / after the playhead; while it plays "before" has to get past the one it just left. */
function toSeam(dir) {
  const l = C.seams(cut);
  const gap = playing() && dir < 0 ? 900 : 1;
  const to = dir < 0 ? l.filter((s) => s < S.u - gap).pop() : l.find((s) => s > S.u + 1);
  if (to === undefined) return say(dir < 0 ? 'This is the start' : 'This is the end');
  const was = S.u;
  place(to);
  settle(was, S.u);
  keep();
}

const svg = (id) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${I[id]}"/>${id === 'back' || id === 'on' ? '<text x="12" y="16.4">5</text>' : ''}</svg>`;
function button(id) {
  const a = ACT[id];
  const el = document.createElement('button');
  el.type = 'button';
  el.dataset.act = id;
  el.setAttribute('aria-label', a.name);
  if (id === 'none') return (el.className = 'empty'), (el.disabled = true), el;
  el.innerHTML = id === 'speed' ? `<b>${speed}×</b><i>Speed</i>` : `${svg(id)}<i>${a.label || a.name}</i>`;
  let t1, t2;
  const off = () => (clearTimeout(t1), clearInterval(t2), (S.doom = null));
  el.addEventListener('pointerdown', (e) => {
    off();
    if (el.disabled) return;
    if (a.takes) S.doom = a.takes(S.u);
    if (!a.again) return;
    e.preventDefault();
    a.run(S.u);
    t1 = setTimeout(() => (t2 = setInterval(() => a.run(S.u), id === 'prev' || id === 'next' ? 330 : 170)), 420);
  });
  for (const k of ['pointerup', 'pointercancel', 'pointerleave']) el.addEventListener(k, off);
  // shown in red for a moment even when he only taps
  el.addEventListener('click', () => !a.again && a.run(S.u));
  return el;
}

/** The round button: tap = cut where the finger came down, twice and held = what he chose. */
function cutButton() {
  const el = document.createElement('button');
  el.type = 'button';
  el.id = 'cut';
  el.className = 'round';
  el.dataset.act = 'cut';
  el.innerHTML = `<span><svg class="ring" viewBox="0 0 80 80" aria-hidden="true"><circle cx="40" cy="40" r="37"/></svg>${svg('cut')}</span><i>Cut</i>`;
  el.setAttribute('aria-label', 'Cut');
  let u0 = 0;
  let t1 = 0;
  let last = null; // the tap before: { at, u, did }
  let held = false;
  let twice = false;
  const HOLD = 520;
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    held = false;
    twice = !!last && performance.now() - last.at < 340 && set.twice !== 'none';
    u0 = twice ? last.u : S.u;
    if (twice || set.hold === 'none') return;
    const a = ACT[set.hold];
    const t0 = performance.now();
    clearInterval(t1);
    t1 = setInterval(() => {
      const k = (performance.now() - t0 - 140) / (HOLD - 140);
      if (k < 0) return;
      el.style.setProperty('--hold', Math.min(1, k));
      if (a.takes) S.doom = a.takes(u0);
      if (k < 1) return;
      end();
      held = true;
      last = null;
      a.run(u0);
    }, 16);
  });
  const end = () => {
    clearInterval(t1);
    el.style.setProperty('--hold', 0);
    S.doom = null;
  };
  el.addEventListener('pointerup', () => {
    end();
    if (held) return;
    if (twice) {
      // the first tap made a cut there: it was the start of this
      if (last.did && undo.length) {
        const s = undo.pop();
        cut = { ...s.cut, title: cut.title, channel: cut.channel, dur: cut.dur };
        S.i = C.at(cut, S.u).i;
      }
      const u = last.u;
      last = null;
      return ACT[set.twice].run(u);
    }
    const did = ACT.cut.run(u0);
    last = { at: performance.now(), u: u0, did };
    // the first few times: what else this button can do
    const seen = Number(localStorage.getItem('hookset-cut-hint')) || 0;
    if (did && seen < 4) {
      const more = [set.twice !== 'none' && `Tap twice: ${ACT[set.twice].name.toLowerCase()}`, set.hold !== 'none' && `hold: ${ACT[set.hold].name.toLowerCase()}`].filter(Boolean).join(' · ');
      if (more) say(more, 5000);
      localStorage.setItem('hookset-cut-hint', seen + 1);
    }
  });
  el.addEventListener('pointercancel', end);
  return el;
}
function playButton() {
  const el = document.createElement('button');
  el.type = 'button';
  el.id = 'play';
  el.className = 'round';
  el.dataset.act = 'play';
  el.innerHTML = '<span></span><i>Play</i>';
  el.onclick = ACT.play.run;
  return el;
}
function rails() {
  const fill = (el, ids, main) => {
    const [a, b, c, d, wide] = ids;
    const grid = document.createElement('div');
    grid.className = 'pads';
    grid.append(...[a, b, c, d].map(button));
    const w = button(wide);
    w.classList.add('wide');
    el.replaceChildren(grid, w, main);
  };
  fill($('cutSide'), set.cutSide, cutButton());
  fill($('playSide'), set.playSide, playButton());
  $('edit').classList.toggle('swap', !!set.swap);
  shownPlay = null;
  if (cut) render();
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
/** What the Cut button, the side buttons and the timeline do. Every change counts at once. */
function setup() {
  pause();
  const put = (p) => {
    set = { ...set, ...p };
    try {
      localStorage.setItem(SET_KEY, JSON.stringify(set));
    } catch {}
    rails();
    rows();
  };
  const pick = (value, ids, done) => {
    const el = document.createElement('select');
    for (const id of ids) el.append(Object.assign(document.createElement('option'), { value: id, textContent: ACT[id].name }));
    el.value = value;
    el.onchange = () => done(el.value);
    return el;
  };
  const flip = (on, done) => {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = `flip ${on ? 'on' : ''}`;
    el.setAttribute('role', 'switch');
    el.setAttribute('aria-checked', on);
    el.onclick = () => done(!on);
    return el;
  };
  const row = (label, el) => {
    const r = document.createElement('label');
    r.append(Object.assign(document.createElement('span'), { textContent: label }), el);
    return r;
  };
  const group = (title, ...l) => {
    const g = document.createElement('fieldset');
    g.append(Object.assign(document.createElement('legend'), { textContent: title }), ...l);
    return g;
  };
  const WHERE = ['Top left', 'Top right', 'Below left', 'Below right', 'Wide'];
  const side = (key) => WHERE.map((w, i) => row(w, pick(set[key][i], SIDE, (v) => put({ [key]: set[key].map((x, k) => (k === i ? v : x)) }))));
  const rows = () =>
    $('setRows').replaceChildren(
      group('Cut button', row('Tap', Object.assign(document.createElement('em'), { textContent: 'Cut' })), row('Tap twice', pick(set.twice, GESTURE, (v) => put({ twice: v }))), row('Hold', pick(set.hold, GESTURE, (v) => put({ hold: v })))),
      group('Timeline', row('Magnet on cuts', flip(set.magnet, (v) => put({ magnet: v }))), row('Zoom with two fingers', flip(set.pinch, (v) => put({ pinch: v }))), row('Cut on the right, Play on the left', flip(set.swap, (v) => put({ swap: v })))),
      group('Next to Cut', ...side('cutSide')),
      group('Next to Play', ...side('playSide'))
    );
  rows();
  $('set').hidden = false;
  $('setReset').onclick = () => put({ ...SET0 });
}
$('setDone').onclick = () => ($('set').hidden = true);
$('set').addEventListener('pointerdown', (e) => e.target === $('set') && ($('set').hidden = true));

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
const ICON = { play: '<svg viewBox="0 0 24 24"><path d="M8 4.8v14.4L19.5 12z"/></svg>', pause: '<svg viewBox="0 0 24 24"><path d="M7 5h3.6v14H7zM13.4 5H17v14h-3.6z"/></svg>' };
let shownPlay = null;
function drawPlay() {
  const on = !!(ready && [1, 3].includes(yt.getPlayerState()) && started);
  if (shownPlay === on) return;
  shownPlay = on;
  $('play').firstChild.innerHTML = on ? ICON.pause : ICON.play;
  $('play').lastChild.textContent = on ? 'Pause' : 'Play';
  $('play').setAttribute('aria-label', on ? 'Pause' : 'Play');
}
function head() {
  $('title').textContent = nameOf(cut);
}
function render() {
  head();
  for (const b of document.querySelectorAll('#edit [data-act]')) if (ACT[b.dataset.act].off) b.disabled = ACT[b.dataset.act].off();
  for (const b of document.querySelectorAll('[data-act="speed"]')) b.classList.toggle('on', speed !== 1);
  $('zoom').innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13ZM15.5 15.5 21 21M7.5 10.5h6${closeUp() ? '' : 'M10.5 7.5v6'}"/></svg>`;
  $('zoom').setAttribute('aria-label', closeUp() ? 'Show the whole cut' : 'Close up');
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
    const d = S.drag;
    if (d && d.carry && d.carry.push) {
      S.view = clamp(S.view + (d.carry.push * 9000) / S.pps, 0, C.total(cut));
      const u = uAt(d.carry.x);
      d.carry.slot = C.seams(cut).reduce((n, s, i, l) => (Math.abs(s - u) < Math.abs(l[n] - u) ? i : n), 0);
    }
    // he moved off the piece he had picked: the buttons count for what is on the picture
    if (!d && S.view == null && piece() && cut.parts[S.i] && S.sel !== cut.parts[S.i].id) S.sel = null;
    draw();
    drawAll();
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
  requestAnimationFrame(() => cut && (draw(), (S.pps = whole()), keep(), render()));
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
$('send').onclick = send;
$('setup').onclick = setup;
$('time').onclick = askTime;
$('zoom').onclick = () => zoomTo(closeUp() ? whole() : NEAR);
rails();
setSpeed(speed);
// Safari's own pinch zoom stays out
for (const k of ['gesturestart', 'gesturechange']) document.addEventListener(k, (e) => e.preventDefault());
document.addEventListener('dblclick', (e) => e.preventDefault());

// a keyboard, when there is one
document.addEventListener('keydown', (e) => {
  if (!cut || !$('sheet').hidden || !$('set').hidden || e.metaKey || e.altKey) return;
  if (e.ctrlKey) return void (e.key.toLowerCase() === 'z' && (e.preventDefault(), e.shiftKey ? ACT.redo.run() : ACT.undo.run()));
  const act = (id) => () => ACT[id].run(S.u);
  const k = { ' ': act('play'), s: act('cut'), c: act('cut'), q: act('before'), w: act('after'), Delete: act('delete'), Backspace: act('delete'), ArrowUp: act('prev'), ArrowDown: act('next'), ArrowLeft: () => place(S.u - (e.shiftKey ? 1000 : 100)), ArrowRight: () => place(S.u + (e.shiftKey ? 1000 : 100)) }[e.key];
  if (k) (e.preventDefault(), k());
});

const given = new URLSearchParams(location.search).get('url');
if (given) (history.replaceState(null, '', location.pathname), openLink(given));
if (!cut) home();
// read-only view for tests
window.__cut = { get cut() { return cut; }, S, get yt() { return yt; }, get started() { return started; }, get set() { return set; }, C };
