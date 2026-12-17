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

/** Everything a pasted text tells: { video, start (ms or 0), parts } — or { error }. */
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
  const host = u.hostname.replace(/^(www|m|music)\./, '');
  if (/twitch\.tv$/.test(host)) return { error: 'Twitch comes later. For now YouTube links only.' };
  let id = null;
  if (host === 'youtu.be') id = u.pathname.slice(1).split('/')[0];
  else if (/^youtube(-nocookie)?\.com$/.test(host)) id = u.searchParams.get('v') || (/^\/(?:live|shorts|embed|v)\/([\w-]+)/.exec(u.pathname) || [])[1];
  if (!id || !/^[\w-]{11}$/.test(id)) return { error: 'That is no link to a YouTube video.' };
  const t = u.searchParams.get('t') || u.searchParams.get('start') || (/[#&]t=([\dhms.]+)/.exec(u.hash) || [])[1];
  const end = parseTime(u.searchParams.get('end'));
  // times written next to the link ("12:30 - 13:10") become parts right away
  const rest = s.replace(url, ' ');
  const T = String.raw`(\d{1,2}(?::\d{1,2}){1,2}(?:[.,]\d+)?)`;
  const parts = [];
  for (const m of rest.matchAll(new RegExp(`${T}\\s*(?:-|–|—|to|bis)\\s*${T}`, 'gi'))) {
    const a = parseTime(m[1]),
      b = parseTime(m[2]);
    if (b > a) parts.push({ a, b });
  }
  let start = parseTime(t) ?? 0;
  if (!parts.length && end && end > start) parts.push({ a: start, b: end });
  if (!t && parts.length) start = parts[0].a;
  return { video: id, start, parts };
}

export function newCut({ video, start = 0, parts = [] }, now = Date.now()) {
  return { id: uid(), v: 1, video, title: '', channel: '', dur: 0, created: now, updated: now, sent: 0, parts: parts.map((p) => ({ id: uid(), ...p })), texts: [], notes: [], at: start, pps: 24 };
}

export const linkOf = (c, ms = 0) => `https://www.youtube.com/watch?v=${c.video}${ms ? `&t=${Math.floor(ms / 1000)}` : ''}`;
export const total = (c) => c.parts.reduce((n, p) => n + p.b - p.a, 0);
export const partAt = (c, t) => c.parts.find((p) => t >= p.a && t < p.b) || null;

// ---------------------------------------------------------------- edits (each returns a new cut)
export const addPart = (c, a, b) => {
  if (b - a < MIN_PART) return { cut: c, id: null };
  const id = uid();
  // sorted into its place in time; an order made by hand stays as it is
  const inOrder = c.parts.every((p, i) => !i || c.parts[i - 1].a <= p.a);
  const parts = [...c.parts, { id, a: Math.round(a), b: Math.round(b) }];
  if (inOrder) parts.sort((x, y) => x.a - y.a);
  return { cut: { ...c, parts }, id };
};

export const setEdge = (c, id, edge, t) => ({
  ...c,
  parts: c.parts.map((p) => (p.id !== id ? p : edge === 'a' ? { ...p, a: Math.round(clamp(t, 0, p.b - MIN_PART)) } : { ...p, b: Math.round(Math.max(t, p.a + MIN_PART)) })),
});

/** Cut the part under t in two. */
export function splitPart(c, t, prefer) {
  t = Math.round(t);
  const ok = (p) => t - p.a >= MIN_PART && p.b - t >= MIN_PART;
  const p = c.parts.find((x) => x.id === prefer && ok(x)) || c.parts.find(ok);
  if (!p) return { cut: c, id: null };
  const right = { id: uid(), a: t, b: p.b };
  return { cut: { ...c, parts: c.parts.flatMap((x) => (x === p ? [{ ...p, b: t }, right] : [x])) }, id: right.id };
}

export const removeItem = (c, id) => ({ ...c, parts: c.parts.filter((x) => x.id !== id), texts: c.texts.filter((x) => x.id !== id), notes: c.notes.filter((x) => x.id !== id) });

export function moveItem(c, id, to) {
  const parts = c.parts.filter((x) => x.id !== id);
  const me = c.parts.find((x) => x.id === id);
  if (!me) return c;
  parts.splice(clamp(to, 0, parts.length), 0, me);
  return { ...c, parts };
}

/** Where a moment of the video sits in the finished cut (ms), null when it is cut out. */
export function inCut(c, t) {
  let n = 0;
  for (const p of c.parts) {
    if (t >= p.a && t <= p.b) return n + t - p.a;
    n += p.b - p.a;
  }
  return null;
}

// ---------------------------------------------------------------- the file
const line = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n');
const unline = (s) => s.replace(/\\(n|\\)/g, (_, x) => (x === 'n' ? '\n' : '\\'));
const clean = (s) => String(s || '').replace(/[​-‏⁠﻿]/g, '').trim();

/** Readable for people and for Hookset: link, parts in their order, texts and notes with their time in the video. */
export function toText(c) {
  const out = ['Hookset cut 1', linkOf(c)];
  if (clean(c.title)) out.push(`Title: ${line(clean(c.title))}`);
  if (clean(c.channel)) out.push(`Channel: ${line(clean(c.channel))}`);
  out.push(`Id: ${c.id}`, '', 'Parts', ...c.parts.map((p) => `${fmt(p.a)} - ${fmt(p.b)}`));
  const byT = (l) => [...l].sort((a, b) => a.t - b.t);
  if (c.texts.length) out.push('', 'Texts', ...byT(c.texts).map((x) => `${fmt(x.t)} - ${fmt(x.t + x.d)} ${line(x.text)}`));
  if (c.notes.length) out.push('', 'Notes', ...byT(c.notes).map((x) => `${fmt(x.t)} ${line(x.text)}`));
  return `${out.join('\n')}\n`;
}

/** toText back into a cut (also written by hand: a link and times are enough). */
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
    else if ((m = /^(Title|Channel|Id): (.*)$/.exec(r))) c[m[1].toLowerCase()] = unline(m[2]);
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
  const name = (clean(c.title) || clean(c.channel) || 'Cut').replace(/[\\/:*?"<>|#%\n\r]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 50) || 'Cut';
  return `${name} ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}${p(d.getMinutes())}.cut.txt`;
}
