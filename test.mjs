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

test('edits', () => {
  let c = C.newCut({ video: ID });
  let r = C.addPart(c, 5000, 9000);
  r = C.addPart(r.cut, 1000, 2000);
  c = r.cut;
  assert.deepEqual(c.parts.map((p) => p.a), [1000, 5000]);
  assert.equal(C.addPart(c, 5, 50).id, null);
  const s = C.splitPart(c, 7000);
  assert.deepEqual(s.cut.parts.map((p) => [p.a, p.b]), [[1000, 2000], [5000, 7000], [7000, 9000]]);
  assert.equal(C.total(s.cut), 5000);
  assert.equal(C.splitPart(c, 3000).id, null);
  const last = s.cut.parts[2].id;
  const m = C.moveItem(s.cut, last, 0);
  assert.deepEqual(m.parts.map((p) => p.a), [7000, 1000, 5000]);
  assert.equal(C.addPart(m, 20000, 21000).cut.parts.at(-1).a, 20000, 'an order made by hand stays');
  assert.deepEqual([C.inCut(m, 7500), C.inCut(m, 1500), C.inCut(m, 4000)], [500, 2500, null]);
  assert.equal(C.setEdge(c, c.parts[0].id, 'a', 99999).parts[0].a, 1900, 'never inside out');
  assert.equal(C.removeItem(c, c.parts[0].id).parts.length, 1);
});

test('the file there and back', () => {
  let c = C.newCut({ video: ID });
  c.title = 'A: "title" ​';
  c.channel = 'Some One';
  c = C.addPart(C.addPart(c, 750123, 760456).cut, 800001, 800999).cut;
  c = C.moveItem(c, c.parts[1].id, 0);
  c.texts = [{ id: 'a', t: 751000, d: 2000, text: 'two\nlines \\ 12:00 - 13:00' }];
  c.notes = [{ id: 'b', t: 752345, text: 'money sound' }];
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
