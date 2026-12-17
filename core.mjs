// Pure part of the cut page (no DOM): links, times, the edit operations and the file that goes to the PC.
// All times are whole milliseconds of the video.

export const uid = () => Math.random().toString(36).slice(2, 9);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const MIN_PART = 100;

/** "1:02:03.4", "12:30", "754.2", "1h2m3s" → ms (null when it is no time). */
export function parseTime(s) {
  s = String(s ?? '').trim().toLowerCase().replace(',', '.');
  if (!s) return null;
  let m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s?)?$/.exec(s);
  if (m && (m[1] || m[2] || m[3])) return Math.round(((+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0)) * 1000);
  m = /^(?:(\d+):)?(\d{1,3}):(\d{1,2}(?:\.\d+)?)$/.exec(s);
  return m ? Math.round(((+m[1] || 0) * 3600 + +m[2] * 60 + +m[3]) * 1000) : null;
}

/** ms → "12:30.400" (digits = how many after the point; hours only when there are some). */
export function fmt(ms, digits = 3) {
  const k = 10 ** (3 - digits);
  let v = Math.floor(Math.max(0, Math.round(ms)) / k) * k;
  const h = Math.floor(v / 3600000);
  const m = Math.floor((v % 3600000) / 60000);
  const s = Math.floor((v % 60000) / 1000);
  const p = (n, l = 2) => String(n).padStart(l, '0');
  return `${h ? `${h}:${p(m)}` : m}:${p(s)}${digits ? `.${p(v % 1000, 3).slice(0, digits)}` : ''}`;
}

/** The video id of a link, null when it is no link to a YouTube video. */
function videoOf(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = u.hostname.replace(/^(www|m|music)\./, '');
  let id = null;
  if (host === 'youtu.be') id = u.pathname.slice(1).split('/')[0];
  else if (/^youtube(-nocookie)?\.com$/.test(host)) id = u.searchParams.get('v') || (/^\/(?:live|shorts|embed|v)\/([\w-]+)/.exec(u.pathname) || [])[1];
  return id && /^[\w-]{11}$/.test(id) ? id : null;
}

/**
 * Everything a pasted text tells: { video, start (ms or 0), parts, name, left } — or { error }.
 * Also the VOD analyser's "copy timestamps": the clip's title, then per scene its times, the stream and a link.
 * name = the clip's title, left = scenes that belong to another video.
 */
export function readLink(text) {
  const s = String(text || '').trim();
  if (!s) return { error: 'Nothing to paste. Copy the link first.' };
  const url = (/https?:\/\/[^\s<>"']+/i.exec(s) || [/^[\w.]*(youtube\.com|youtu\.be)\/\S+/i.test(s) ? `https://${s.split(/\s/)[0]}` : null])[0];
  if (!url) return /^[\w-]{11}$/.test(s) ? { video: s, start: 0, parts: [] } : { error: 'No link in there. A YouTube link is needed.' };
  let u;
  try {
    u = new URL(url);
  } catch {
    return { error: 'That link is broken.' };
  }
  if (/(^|\.)twitch\.tv$/.test(u.hostname)) return { error: 'Twitch comes later. For now YouTube links only.' };
  const id = videoOf(url);
  if (!id) return { error: 'That is no link to a YouTube video.' };
  const t = u.searchParams.get('t') || u.searchParams.get('start') || (/[#&]t=([\dhms.]+)/.exec(u.hash) || [])[1];
  const end = parseTime(u.searchParams.get('end'));
  // times written next to the link ("12:30 - 13:10") become parts right away
  const links = [...s.matchAll(/https?:\/\/[^\s<>"']+/gi)].map((m) => ({ at: m.index, id: videoOf(m[0]) }));
  const T = String.raw`(\d{1,2}(?::\d{1,2}){1,2}(?:[.,]\d+)?)`;
  const parts = [];
  let first = Math.max(0, s.indexOf(url));
  let left = 0;
  for (const m of s.matchAll(new RegExp(`${T}\\s*(?:-|–|—|to|bis)\\s*${T}`, 'gi'))) {
    const a = parseTime(m[1]),
      b = parseTime(m[2]);
    if (b <= a) continue;
    first = Math.min(first, m.index);
    // the link stands below the times; times behind the last link belong to that one
    const l = links.find((x) => x.at > m.index) || links[links.length - 1];
    if (l && l.id !== id) left++;
    else parts.push({ a, b });
  }
  const name = parts.length
    ? clean(s.slice(0, first).split('\n')[0].replace(/\s*(?:Szene|Scene)\s*\d+\s*:?\s*$/i, '').replace(/\s*\(\d+\s*(?:Szenen?|scenes?)\)\s*$/i, ''))
    : '';
  let start = parseTime(t) ?? 0;
  if (!parts.length && end && end > start) parts.push({ a: start, b: end });
  if (!t && parts.length) start = parts[0].a;
  return { video: id, start, parts, name, left };
}

/** How much of the video lies on the timeline after pasting a link without an end. */
export const FIRST_LEN = 120000;

export function newCut({ video, start = 0, parts = [], name = '' }, now = Date.now()) {
  const l = parts.length ? parts : [{ a: start, b: start + FIRST_LEN }];
  return { id: uid(), v: 2, video, name, title: '', channel: '', dur: 0, created: now, updated: now, sent: 0, parts: l.map((p) => ({ id: uid(), ...p })), texts: [], notes: [], at: 0, pps: 14 };
}

export const linkOf = (c, ms = 0) => `https://www.youtube.com/watch?v=${c.video}${ms ? `&t=${Math.floor(ms / 1000)}` : ''}`;

// ---------------------------------------------------------------- the timeline
// parts = the pieces in their order, without gaps. u = a time in the finished cut, t = a time in the video.
const len = (p) => p.b - p.a;
export const total = (c) => c.parts.reduce((n, p) => n + len(p), 0);
export const startOf = (c, i) => c.parts.slice(0, i).reduce((n, p) => n + len(p), 0);

/** The piece at u and the moment of the video there; on a cut the piece behind it, at the very end the last one. */
export function at(c, u) {
  let n = 0;
  for (let i = 0; i < c.parts.length; i++) {
    const p = c.parts[i];
    if (u < n + len(p)) return { i, p, t: Math.round(p.a + Math.max(0, u - n)), u0: n };
    n += len(p);
  }
  const i = c.parts.length - 1;
  return { i, p: c.parts[i], t: c.parts[i].b, u0: n - len(c.parts[i]) };
}

/** Where a moment of the video sits in the cut, null when it was taken out. */
export function inCut(c, t) {
  let n = 0;
  for (const p of c.parts) {
    if (t >= p.a && t < p.b) return n + t - p.a;
    n += len(p);
  }
  return null;
}

// Edits return { cut, u } (u = where the playhead belongs afterwards) or null when there is nothing to do.
const put = (c, i, ...l) => ({ ...c, parts: [...c.parts.slice(0, i), ...l, ...c.parts.slice(i + 1)] });

export function split(c, u) {
  const { i, p, t, u0 } = at(c, u);
  if (t - p.a < MIN_PART || p.b - t < MIN_PART) return null;
  return { cut: put(c, i, { ...p, b: t }, { id: uid(), a: t, b: p.b }), u: u0 + t - p.a };
}

/** Take a piece out, the rest closes up. The last piece stays. */
export function remove(c, id) {
  const i = c.parts.findIndex((p) => p.id === id);
  if (i < 0 || c.parts.length < 2) return null;
  return { cut: put(c, i), u: startOf(c, i) };
}

/**
 * Take out everything from the last cut to u ('left') or from u to the next cut ('right'). Right on a cut: the whole
 * piece on that side.
 */
export function removeSide(c, u, side) {
  const { i, p, t, u0 } = at(c, u);
  if (side === 'left' && t <= p.a) return i ? remove(c, c.parts[i - 1].id) : null;
  if (side === 'right' && t >= p.b) return null;
  const q = side === 'left' ? { ...p, a: t } : { ...p, b: t };
  if (len(q) >= MIN_PART) return { cut: put(c, i, q), u: side === 'left' ? u0 : u0 + len(q) };
  return remove(c, p.id);
}
/** What removeSide would take out: [from, to] in the cut, null when there is nothing. */
export function sideSpan(c, u, side) {
  const { i, p, t, u0 } = at(c, u);
  if (side === 'right') return t >= p.b ? null : [u0 + t - p.a, u0 + len(p)];
  if (t > p.a) return [u0, u0 + t - p.a];
  return i ? [startOf(c, i - 1), u0] : null;
}

/** The places where pieces meet, with the start and the end. */
export function seams(c) {
  const out = [0];
  for (const p of c.parts) out.push(out[out.length - 1] + len(p));
  return out;
}
export const nearSeam = (c, u) => seams(c).reduce((n, s) => (Math.abs(s - u) < Math.abs(n - u) ? s : n), 0);

/** Move an edge of a piece to a moment of the video. It stops where the piece next to it already goes on. */
export function trim(c, id, edge, t) {
  const i = c.parts.findIndex((p) => p.id === id);
  const p = c.parts[i],
    prev = c.parts[i - 1],
    next = c.parts[i + 1];
  if (edge === 'a') return put(c, i, { ...p, a: Math.round(clamp(t, prev && prev.b <= p.a ? prev.b : 0, p.b - MIN_PART)) });
  const max = next && next.a >= p.b ? next.a : c.dur || Infinity;
  return put(c, i, { ...p, b: Math.round(clamp(t, p.a + MIN_PART, max)) });
}

/** Bring in more of the video before the first or after the last piece. */
export function extend(c, edge, ms) {
  const p = edge === 'a' ? c.parts[0] : c.parts[c.parts.length - 1];
  const next = trim(c, p.id, edge, edge === 'a' ? p.a - ms : p.b + ms);
  return total(next) > total(c) ? next : null;
}

export function move(c, id, by) {
  const i = c.parts.findIndex((p) => p.id === id);
  if (i < 0 || i + by < 0 || i + by >= c.parts.length) return null;
  const parts = [...c.parts];
  parts.splice(i + by, 0, ...parts.splice(i, 1));
  const cut = { ...c, parts };
  return { cut, u: startOf(cut, i + by) };
}

/** A piece to the seam `slot` (0 = the very start). */
export function moveTo(c, id, slot) {
  const i = c.parts.findIndex((p) => p.id === id);
  const to = slot > i ? slot - 1 : slot;
  return i < 0 || to === i ? null : move(c, id, to - i);
}

export const dropMark = (c, id) => ({ ...c, texts: c.texts.filter((x) => x.id !== id), notes: c.notes.filter((x) => x.id !== id) });
// ---------------------------------------------------------------- the file
const line = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n');
const unline = (s) => s.replace(/\\(n|\\)/g, (_, x) => (x === 'n' ? '\n' : '\\'));
// blank and invisible characters at the ends (inside they hold emojis together)
const clean = (s) => String(s || '').replace(/^[\s\u200b-\u200f\u2060\ufeff]+|[\s\u200b-\u200f\u2060\ufeff]+$/g, '');

/** Readable for people and for Hookset: link, parts in their order, texts and notes with their time in the video. */
export function toText(c) {
  const out = ['Hookset cut 1', linkOf(c)];
  if (clean(c.name)) out.push(`Clip: ${line(clean(c.name))}`);
  if (clean(c.title)) out.push(`Title: ${line(clean(c.title))}`);
  if (clean(c.channel)) out.push(`Channel: ${line(clean(c.channel))}`);
  out.push(`Id: ${c.id}`, '', 'Parts', ...c.parts.map((p) => `${fmt(p.a)} - ${fmt(p.b)}`));
  // what sits on a moment that was taken out is gone with it
  const left = (l) => l.filter((x) => inCut(c, x.t) != null).sort((a, b) => inCut(c, a.t) - inCut(c, b.t));
  const texts = left(c.texts),
    notes = left(c.notes);
  if (texts.length) out.push('', 'Texts', ...texts.map((x) => `${fmt(x.t)} - ${fmt(x.t + x.d)} ${line(x.text)}`));
  if (notes.length) out.push('', 'Notes', ...notes.map((x) => `${fmt(x.t)} ${line(x.text)}`));
  return `${out.join('\n')}\n`;
}

/** toText back into a cut (also one written by hand: a link and times are enough). */
export function fromText(text) {
  const rows = String(text || '').split(/\r?\n/).map((r) => r.trim());
  const link = readLink(rows.find((r) => /youtu/i.test(r)) || '');
  if (link.error) return null;
  const c = newCut({ video: link.video, start: 0 });
  c.parts = [];
  let part = 'Parts';
  const T = String.raw`(\d+(?::\d{1,2}){1,2}(?:[.,]\d+)?)`;
  for (const r of rows) {
    let m;
    if (/^(Parts|Texts|Notes)$/i.test(r)) part = r[0].toUpperCase() + r.slice(1).toLowerCase();
    else if ((m = /^(Clip|Title|Channel|Id): (.*)$/.exec(r))) c[m[1] === 'Clip' ? 'name' : m[1].toLowerCase()] = unline(m[2]);
    else if ((m = new RegExp(`^${T}\\s*[-–]\\s*${T}\\s*(.*)$`).exec(r))) {
      const a = parseTime(m[1]),
        b = parseTime(m[2]);
      if (b > a) part === 'Texts' ? c.texts.push({ id: uid(), t: a, d: b - a, text: unline(m[3]) }) : c.parts.push({ id: uid(), a, b });
    } else if (part === 'Notes' && (m = new RegExp(`^${T}\\s+(.*)$`).exec(r))) c.notes.push({ id: uid(), t: parseTime(m[1]), text: unline(m[2]) });
  }
  return c;
}

export function fileName(c, d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  const name = (clean(c.name) || clean(c.title) || clean(c.channel) || 'Cut').replace(/[\\/:*?"<>|#%\n\r]+/g, ' ').replace(/\s+/g, ' ').trim();
  // whole characters, half an emoji breaks the name
  const short = [...name].slice(0, 50).join('').trim() || 'Cut';
  return `${short} ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}${p(d.getMinutes())}.cut.txt`;
}
