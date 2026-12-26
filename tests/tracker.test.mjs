import test from 'node:test';
import assert from 'node:assert/strict';
import { Tracker, cameraShift, wasLookedAt } from '../web/tracker.js';
import { merge } from '../web/decode.js';
const box = (w, x = 100, score = 0.8) => ({ x, y: 100, w, h: w / 2, score });
const play = (t, frames, step = 0.5, from = 0) => frames.flatMap((f, i) => t.update(f, 1000, from + i * step));

test('a one-frame flash never alerts', () => {
  assert.equal(play(new Tracker(), [[box(50)], [], [], [], [], [], [], []]).length, 0);
});
test('a steady ship alerts once, at level 1', () => {
  const a = play(new Tracker(), Array(30).fill([box(50)]));
  assert.deepEqual(a.map((x) => x.level), [1]);
});
test('flicker seen in a third of frames does not alert', () => {
  assert.equal(play(new Tracker(), Array.from({ length: 30 }, (_, i) => (i % 3 ? [] : [box(50)]))).length, 0);
});
test('an approaching ship climbs 1, 2, 3', () => {
  const a = play(new Tracker(), Array.from({ length: 80 }, (_, i) => [box(60 + i * 8, 100)]));
  assert.deepEqual(a.map((x) => x.level), [1, 2, 3]);
  assert.equal(a[1].why, 'coming closer');
});
test('a ship already very close goes straight to level 3', () => {
  assert.deepEqual(play(new Tracker(), Array(10).fill([box(600)])).map((x) => x.level), [3]);
});
test('an ignored alert escalates; an answered one does not', () => {
  for (const [ack, want] of [[false, 1], [true, 0]]) {
    const t = new Tracker(), [a] = play(t, Array(8).fill([box(50)]));
    if (ack) t.acknowledge(a.id);
    assert.equal(t.escalate(60).length, 0);
    assert.equal(t.escalate(200).length, want);
    assert.equal(t.escalate(400).length, 0);
  }
});
test('two ships alert separately', () => {
  const a = play(new Tracker(), Array(10).fill([box(50, 100), box(50, 700)]));
  assert.equal(new Set(a.map((x) => x.id)).size, 2);
});
test('a ship that leaves and returns alerts again', () => {
  const s = Array(8).fill([box(50)]);
  assert.equal(play(new Tracker(), [...s, ...Array(30).fill([]), ...s]).length, 2);
  assert.equal(play(new Tracker(), [...s, ...Array(12).fill([]), ...s]).length, 1); // 6 seconds: the same ship
});
test('a slow device, one look every 5 seconds, still alerts', () => {
  assert.equal(play(new Tracker(), Array(5).fill([box(50)]), 5).length, 1);
});
test('boats that move far between looks keep one identity', () => {
  const a = play(new Tracker(), Array.from({ length: 12 }, (_, i) => [box(50, 60 + i * 55), box(50, 80 + i * 55 + 300)]), 0.33);
  assert.equal(new Set(a.map((x) => x.id)).size, 2);
});
test('ship and boat need clear proof, otherwise it is a vessel', () => {
  assert.equal(Tracker.name(0.9, 0.05), 'Ship');
  assert.equal(Tracker.name(0.1, 0.6), 'Boat');
  assert.equal(Tracker.name(0.02, 0.001), 'Vessel');
  assert.equal(Tracker.name(0.5, 0.4), 'Vessel');
});
test('escalation can be turned off', () => {
  const t = new Tracker({ ackSec: 0 }); play(t, Array(8).fill([box(50)]));
  assert.equal(t.escalate(9999).length, 0);
});
test('part of an announced ship is not announced again', () => {
  const ship = { x: 100, y: 100, w: 400, h: 150, score: 0.9 }, bow = { x: 380, y: 110, w: 110, h: 120, score: 0.6 };
  assert.equal(play(new Tracker(), [...Array(8).fill([ship]), ...Array(10).fill([ship, bow])]).length, 1);
});
test('a big ship behind a small one keeps its box; a zoomed-in part does not get one', () => {
  const ship = { x: 100, y: 100, w: 400, h: 150, score: 0.5 }, tug = { x: 200, y: 180, w: 80, h: 60, score: 0.9 };
  assert.equal(merge([tug, ship], []).length, 2);
  assert.equal(merge([ship], [tug]).length, 1);
  assert.equal(merge([ship], [{ ...tug, x: 700 }]).length, 2);
});
test('a faint one that keeps showing up alerts after 4 seconds, and not before', () => {
  const f = { ...box(50, 100, 0.18), faint: true };
  assert.equal(play(new Tracker(), Array(8).fill([f])).length, 0); // 3.5 seconds
  assert.equal(play(new Tracker(), Array(30).fill([f])).length, 1);
  assert.equal(play(new Tracker({ faintSec: 0 }), Array(30).fill([f])).length, 0);
});
test('a faint one that comes and goes never alerts', () => {
  const f = { ...box(50, 100, 0.18), faint: true };
  assert.equal(play(new Tracker(), Array.from({ length: 40 }, (_, i) => (i % 2 ? [] : [f]))).length, 0);
});
test('a faint look keeps a known ship in view, so it is not announced twice', () => {
  const f = { ...box(50, 100, 0.18), faint: true };
  assert.equal(play(new Tracker(), [...Array(6).fill([box(50)]), ...Array(40).fill([f]), ...Array(6).fill([box(50)])]).length, 1);
});
test('a faint box never hides a clear one', () => {
  const big = box(400, 100, 0.16), small = { x: 200, y: 150, w: 60, h: 30, score: 0.8 };
  assert.deepEqual(merge([big], [small], 0.3).map((b) => b.score), [0.8]);
  assert.equal(merge([box(400, 100, 0.16)], [], 0.3)[0].faint, true);
});
test('boats keep their identity when the camera swings between two looks', () => {
  const at = (dx) => [box(30, 200 + dx), { ...box(34, 420 + dx), y: 300 }, { ...box(28, 700 + dx), y: 180 }];
  const a = play(new Tracker(), [0, 0, 90, 180, 180, 270, 360, 360].map(at));
  assert.equal(new Set(a.map((x) => x.id)).size, 3);
  assert.equal(a.length, 3);
});
test('one boat moving among still ones is not taken for a camera swing', () => {
  const still = [box(30, 200), box(30, 500)], a = { ...box(30, 700), y: 300 }, b = { ...a, x: 760 };
  assert.deepEqual(cameraShift([...still, a], [...still, b], 250), { x: 0, y: 0 });
});
test('a ship in a window left for later is not counted as missed', () => {
  const left = [{ x: 0, y: 0, w: 400, h: 400 }], b = box(50);
  assert.equal(wasLookedAt(b, [], left), false);
  assert.equal(wasLookedAt(b, left, []), true);
  assert.equal(wasLookedAt({ x: 380, y: 100, w: 100, h: 50 }, [], left), true); // fits no window: the whole picture decides
  const run = (o) => { const t = new Tracker(); return Array.from({ length: 12 }, (_, i) => t.update(i % 4 ? [] : [box(50)], 1000, i * 0.25, i % 4 ? o : {})).flat().length; };
  assert.equal(run({ left }), 1);
  assert.equal(run({}), 0);
});

test('the second look keeps a buoy quiet, lets a boat through, and nothing is said before it', () => {
  const run = (none) => {
    const t = new Tracker({ min: 0.3, weigh: (b, n = 0.3) => (n > 0.8 ? 0.05 : (b.raw ?? b.score)) }), got = [];
    for (let i = 0; i < 14; i++) {
      got.push(...t.update([{ x: 100, y: 100, w: 60, h: 30, score: 0.6 }], 1000, i / 2));
      if (none !== null && i > 5) for (const k of t.tracks) t.vote(k, 0, 1 - none, none);
    }
    return got.length;
  };
  assert.equal(run(0.95), 0); assert.equal(run(0.1), 1); assert.equal(run(null), 0);
});
