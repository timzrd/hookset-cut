// node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import * as C from './core.mjs';

const ID = 'abcdefghijk';

test('times', () => {
  for (const [s, v] of [['12:30', 750000], ['1:02:03.4', 3723400], ['754.25', 754250], ['754s', 754000], ['1h2m3s', 3723000], ['12:30,5', 750500], ['x', null], ['', null]]) assert.equal(C.parseTime(s), v, s);
  assert.equal(C.fmt(3723400), '1:02:03.400');
  assert.equal(C.fmt(750480, 1), '12:30.4');
  assert.equal(C.fmt(59999, 0), '0:59');
  for (let i = 0; i < 2000; i++) {
    const t = Math.floor(Math.random() * 3e7);
    assert.equal(C.parseTime(C.fmt(t)), t);
  }
});

test('links', () => {
  for (const [s, start] of [
    [`https://www.youtube.com/watch?v=${ID}&t=754s`, 754000],
    [`https://youtu.be/${ID}?si=abc&t=1h2m3s`, 3723000],
    [`https://m.youtube.com/watch?t=12&v=${ID}`, 12000],
    [`https://www.youtube.com/live/${ID}?t=90`, 90000],
    [`look at this: https://www.youtube.com/embed/${ID}?start=5 nice`, 5000],
    [`youtube.com/watch?v=${ID}`, 0],
    [ID, 0],
  ])
    assert.deepEqual([C.readLink(s).video, C.readLink(s).start], [ID, start], s);
  assert.deepEqual(C.readLink(`https://youtu.be/${ID} 12:30 - 13:10, 14:00.5-14:10`).parts, [{ a: 750000, b: 790000 }, { a: 840500, b: 850000 }]);
  assert.equal(C.readLink(`https://youtu.be/${ID} 12:30 - 13:10`).start, 750000);
  for (const s of ['', 'hello', 'https://example.com/x', 'https://www.twitch.tv/videos/1', 'https://www.youtube.com/@someone']) assert.ok(C.readLink(s).error, s);
});

const spans = (c) => c.parts.map((p) => [p.a, p.b]);
test('a pasted link lies on the timeline', () => {
  assert.deepEqual(spans(C.newCut(C.readLink(`https://youtu.be/${ID}?t=600`))), [[600000, 720000]]);
  assert.deepEqual(spans(C.newCut(C.readLink(`https://youtu.be/${ID} 0:10-0:20`))), [[10000, 20000]]);
});

test("the VOD analyser's copied timestamps", () => {
  const url = (t, id = ID) => `https://www.youtube.com/watch?v=${id}&t=${t}s`;
  const one = `A Short Clip 💀\n3:22:12 – 3:22:50 (38 s) · 🎄\n${url(12132)}`;
  const two = `Two Good Scenes 🥺🪽 (2 Szenen)\n\nSzene 1: 1:10:20 – 1:11:20 (60 s)\n🎄\n${url(4220)}\n\nSzene 2: 1:11:57 – 1:12:02 (5 s)\n🎄 · 05.12.2026\n${url(4317)}`;
  const want = [
    [one, 'A Short Clip 💀', [[12132000, 12170000]]],
    [two, 'Two Good Scenes 🥺🪽', [[4220000, 4280000], [4317000, 4322000]]],
    [two.replace('Two Good Scenes 🥺🪽', 'Top 5 (no joke) 3:20 in 🤷‍♂️'), 'Top 5 (no joke) 3:20 in 🤷‍♂️', [[4220000, 4280000], [4317000, 4322000]]],
  ];
  // as copied, from Windows, with blanks around it, and as a one-line field leaves it
  for (const [s, name, l] of want)
    for (const v of [s, s.replace(/\n/g, '\r\n'), `\n ${s}\n\n`, s.replace(/\n/g, '')]) {
      const r = C.readLink(v);
      const c = C.newCut(r);
      assert.deepEqual([r.video, r.name, r.left, spans(c), c.name], [ID, name, 0, l, name], v);
    }
  // a scene of another stream stays out
  const r = C.readLink(two.replace(url(4317), url(4317, 'lmnopqrstuv')));
  assert.deepEqual([r.video, r.left, r.parts.length], [ID, 1, 1]);
  assert.equal(C.readLink(`look: ${url(5)}`).name, '');
  const c = { ...C.newCut(C.readLink(two)), title: '🎄' };
  assert.deepEqual([C.fromText(C.toText(c)).name, spans(C.fromText(C.toText(c)))], [c.name, spans(c)]);
  assert.match(C.fileName(c, new Date(2026, 11, 17, 9, 5)), /^Two Good Scenes 🥺🪽 2026-12-17 0905\.cut\.txt$/);
  assert.ok(C.fileName({ ...c, name: '💀'.repeat(80) }).isWellFormed());
});

test('cutting', () => {
  const c = C.newCut({ video: ID, start: 10000 });
  assert.equal(C.split(c, 50), null);
  let r = C.split(C.split(c, 20000).cut, 50000);
  assert.deepEqual(spans(r.cut), [[10000, 30000], [30000, 60000], [60000, 130000]]);
  // the middle out: the rest closes up
  r = C.remove(r.cut, r.cut.parts[1].id);
  assert.deepEqual([spans(r.cut), r.u, C.total(r.cut)], [[[10000, 30000], [60000, 130000]], 20000, 90000]);
  const m = r.cut;
  assert.deepEqual([C.at(m, 19999).t, C.at(m, 20000).t, C.at(m, 90000).t, C.at(m, 99999).i], [29999, 60000, 130000, 1]);
  assert.deepEqual([C.inCut(m, 29999), C.inCut(m, 45000), C.inCut(m, 61000)], [19999, null, 21000]);
  // left / right of the playhead up to the next cut
  r = C.removeSide(m, 25000, 'left');
  assert.deepEqual([spans(r.cut), r.u], [[[10000, 30000], [65000, 130000]], 20000]);
  r = C.removeSide(m, 25000, 'right');
  assert.deepEqual([spans(r.cut), r.u], [[[10000, 30000], [60000, 65000]], 25000]);
  assert.equal(C.removeSide(m, 90000, 'right'), null);
  assert.deepEqual(spans(C.removeSide(m, 20000, 'right').cut), [[10000, 30000]], 'on a cut: the whole piece');
  assert.equal(C.remove({ ...m, parts: [m.parts[0]] }, m.parts[0].id), null, 'the last piece stays');
  // edges: what was taken out comes back, never twice
  assert.deepEqual(spans(C.trim(m, m.parts[0].id, 'b', 99999)), [[10000, 60000], [60000, 130000]]);
  assert.deepEqual(spans(C.trim(m, m.parts[1].id, 'a', 0)), [[10000, 30000], [30000, 130000]]);
  assert.deepEqual(spans(C.trim(m, m.parts[0].id, 'a', 99999)), [[29900, 30000], [60000, 130000]]);
  assert.deepEqual(spans(C.extend(m, 'a', 30000)), [[0, 30000], [60000, 130000]]);
  assert.deepEqual(spans(C.extend({ ...m, dur: 140000 }, 'b', 30000)), [[10000, 30000], [60000, 140000]]);
  assert.equal(C.extend({ ...m, dur: 130000 }, 'b', 30000), null);
  r = C.move(m, m.parts[1].id, -1);
  assert.deepEqual([spans(r.cut), r.u], [[[60000, 130000], [10000, 30000]], 0]);
  assert.equal(C.move(m, m.parts[1].id, 1), null);
});

test('cuts the playhead sticks to, what a button would take out, another place', () => {
  const c = { ...C.newCut({ video: ID }), parts: [{ id: 'x', a: 0, b: 1000 }, { id: 'y', a: 5000, b: 7000 }, { id: 'z', a: 9000, b: 12000 }] };
  assert.deepEqual(C.seams(c), [0, 1000, 3000, 6000]);
  assert.deepEqual([C.nearSeam(c, 1900), C.nearSeam(c, 2100), C.nearSeam(c, 99999)], [1000, 3000, 6000]);
  for (const side of ['left', 'right'])
    for (let u = 0; u <= 6000; u += 125) {
      const span = C.sideSpan(c, u, side);
      const r = C.removeSide(c, u, side);
      assert.equal(!!span, !!r, `${side} ${u}`);
      if (r && span[1] - span[0] >= C.MIN_PART && C.total(c) - C.total(r.cut) !== span[1] - span[0]) assert.ok(C.total(c) - C.total(r.cut) - (span[1] - span[0]) < C.MIN_PART);
      if (r) assert.equal(r.u, side === 'left' || span[0] === u ? span[0] : r.u);
    }
  // on a cut: before = the piece that just ended, after = the one that starts
  assert.deepEqual(C.removeSide(c, 1000, 'left').cut.parts.map((p) => p.id), ['y', 'z']);
  assert.deepEqual(C.removeSide(c, 1000, 'right').cut.parts.map((p) => p.id), ['x', 'z']);
  assert.equal(C.removeSide(c, 0, 'left'), null);
  const ids = (r) => r && r.cut.parts.map((p) => p.id).join('');
  assert.deepEqual([ids(C.moveTo(c, 'x', 3)), ids(C.moveTo(c, 'z', 0)), ids(C.moveTo(c, 'x', 2)), C.moveTo(c, 'y', 1), C.moveTo(c, 'y', 2)], ['yzx', 'zxy', 'yxz', null, null]);
});

test('nothing gets lost or doubled in a thousand cuts', () => {
  let c = C.newCut({ video: ID, start: 10000 });
  c.dur = 200000;
  for (let n = 0; n < 4000; n++) {
    const u = Math.random() * C.total(c);
    const p = c.parts[Math.floor(Math.random() * c.parts.length)];
    const k = Math.floor(Math.random() * 6);
    const r = [() => C.split(c, u), () => C.remove(c, p.id), () => C.removeSide(c, u, 'left'), () => C.removeSide(c, u, 'right'), () => ({ cut: C.trim(c, p.id, n % 2 ? 'a' : 'b', Math.random() * 200000), u: 0 }), () => ({ cut: C.extend(c, n % 2 ? 'a' : 'b', 5000) || c, u: 0 })][k]();
    if (!r) continue;
    c = r.cut;
    assert.ok(c.parts.length && r.u >= 0 && r.u <= C.total(c));
    c.parts.forEach((q, i) => assert.ok(q.b - q.a >= C.MIN_PART && q.a >= 0 && q.b <= 200000 && Number.isInteger(q.a) && (!i || c.parts[i - 1].b <= q.a)));
  }
});
test('the file there and back', () => {
  let c = C.newCut({ video: ID });
  c.title = 'A: "title" ​';
  c.channel = 'Some One';
  c.parts = [{ id: 'x', a: 800001, b: 800999 }, { id: 'y', a: 750123, b: 760456 }];
  c.texts = [{ id: 'a', t: 751000, d: 2000, text: 'two\nlines \\ 12:00 - 13:00' }];
  c.notes = [{ id: 'b', t: 752345, text: 'money sound' }];
  assert.ok(!C.toText({ ...c, notes: [{ id: 'z', t: 5, text: 'cut away' }] }).includes('cut away'));
  const t = C.toText(c);
  const b = C.fromText(t);
  const bare = (l) => l.map(({ id, ...x }) => x);
  assert.deepEqual([b.video, b.title, b.channel, b.id], [ID, 'A: "title"', 'Some One', c.id]);
  for (const k of ['parts', 'texts', 'notes']) assert.deepEqual(bare(b[k]), bare(c[k]), k);
  // written by hand
  assert.deepEqual(bare(C.fromText(`https://youtu.be/${ID}\n12:30.4 - 12:41.25\n1:00:00 - 1:00:05`).parts), [{ a: 750400, b: 761250 }, { a: 3600000, b: 3605000 }]);
  assert.equal(C.fromText('nothing'), null);
  assert.match(C.fileName(c, new Date(2026, 11, 17, 9, 5)), /^A title 2026-12-17 0905\.cut\.txt$/);
});
