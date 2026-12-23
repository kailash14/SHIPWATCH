import test from 'node:test';
import assert from 'node:assert/strict';
import { Tracker } from '../web/tracker.js';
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
  assert.equal(play(new Tracker(), [...s, ...Array(10).fill([]), ...s]).length, 2);
});
test('a slow device, one look every 5 seconds, still alerts', () => {
  assert.equal(play(new Tracker(), Array(5).fill([box(50)]), 5).length, 1);
});
test('boats that move far between looks keep one identity', () => {
  const a = play(new Tracker(), Array.from({ length: 12 }, (_, i) => [box(50, 60 + i * 55), box(50, 80 + i * 55 + 300)]), 0.33);
  assert.equal(new Set(a.map((x) => x.id)).size, 2);
});
test('ship needs clear proof, otherwise it is a boat', () => {
  assert.equal(Tracker.name(0.9, 0.05), 'Ship');
  assert.equal(Tracker.name(0.02, 0.001), 'Boat');
  assert.equal(Tracker.name(0.5, 0.3), 'Boat');
});
test('escalation can be turned off', () => {
  const t = new Tracker({ ackSec: 0 }); play(t, Array(8).fill([box(50)]));
  assert.equal(t.escalate(9999).length, 0);
});
