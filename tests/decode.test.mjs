import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { recognise, decode, tables, namesIn, extras, Rota, cellsOf, fit, weigh, merge, owedWindows } from '../web/decode.js';

const near = (got, want) => { assert.equal(got.length, 1); for (const k in want) assert.ok(Math.abs(got[0][k] - want[k]) < 0.01, `${k}: ${got[0][k]}, not ${want[k]}`); };
const boat = { cx: 100, cy: 60, w: 40, h: 20, score: 0.8 };

test('the kind of model is told from the shape of its answer', () => {
  assert.deepEqual(recognise([[1, 8400, 85]], 640), { family: 'yolox', kinds: 80, ship: [8] });
  assert.deepEqual(recognise([[1, 3549, 6]], 416), { family: 'yolox', kinds: 1, ship: [0] });
  assert.deepEqual(recognise([[1, 84, 8400]], 640), { family: 'yolo', kinds: 80, ship: [8] });
  assert.equal(recognise([[1, 300, 6]], 640).family, 'end');
  assert.deepEqual(recognise([[1, 300, 4], [1, 300, 91]], 384), { family: 'detr', box: 0, say: 1, kinds: 91, ship: [9] });
  assert.throws(() => recognise([[1, 5, 7]], 640), /does not know/);
});
test('ships are found by name, or by the numbers given', () => {
  assert.deepEqual(recognise([[1, 8, 8400]], 640, { 0: 'swimmer', 1: 'boat', 2: 'jetski', 3: 'buoy' }).ship, [1, 2]);
  assert.deepEqual(recognise([[1, 8, 8400]], 640, null, [3]).ship, [3]);
  assert.throws(() => recognise([[1, 8, 8400]], 640), /which ones are ships/);
  assert.deepEqual(namesIn(new TextEncoder().encode(`junk names {0: 'person', 1: "fisherman's boat"} end`)), { 0: 'person', 1: "fisherman's boat" });
  assert.equal(namesIn(new Uint8Array(10)), null);
});
test('each family of model gives the same boat from its own kind of answer', () => {
  const size = 96, cells = cellsOf(size);
  const x = new Float32Array(cells * 6), at = 7 * 12 + 4; // cell 4, 7 of the finest grid
  x.set([100 / 8 - 4, 60 / 8 - 7, Math.log(40 / 8), Math.log(20 / 8), 1, 0.8], at * 6);
  near(decode(recognise([[1, cells, 6]], size), [x], size, 0.3), boat);
  const y = new Float32Array(cells * 84); [100, 60, 40, 20].forEach((v, k) => { y[k * cells + 5] = v; }); y[(4 + 8) * cells + 5] = 0.8;
  near(decode(recognise([[1, 84, cells]], size), [y], size, 0.3), boat);
  y[(4 + 5) * cells + 5] = 0.9; // looks more like a bus
  assert.equal(decode(recognise([[1, 84, cells]], size), [y], size, 0.3).length, 0);
  const e = new Float32Array(300 * 6); e.set([80, 50, 120, 70, 0.8, 8], 12);
  near(decode(recognise([[1, 300, 6]], size), [e], size, 0.3), boat);
  const box = new Float32Array(300 * 4), say = new Float32Array(300 * 91).fill(-9); box.set([100 / 96, 60 / 96, 40 / 96, 20 / 96], 8); say[2 * 91 + 9] = Math.log(4);
  near(decode(recognise([[1, 300, 4], [1, 300, 91]], size), [box, say], size, 0.3), boat);
});
test('colours reach each model in the order and range it expects', () => {
  assert.deepEqual(tables('yolox').map((t) => [t.from, t.table[255]]), [[2, 255], [1, 255], [0, 255]]);
  assert.deepEqual(tables('yolo').map((t) => [t.from, t.table[255]]), [[0, 1], [1, 1], [2, 1]]);
});
test('a slow device gets round every window, and returns sooner to one that helped', () => {
  const list = extras(1000, 600, { far: true }), r = new Rota(), seen = [];
  assert.equal(list.length, 6);
  for (let i = 0; i < 6; i++) seen.push(...r.next(list, 1));
  assert.equal(new Set(seen).size, 6);
  const count = Array(6).fill(0);
  for (let i = 0; i < 30; i++) for (const k of r.next(list, 1)) { r.tell(k, k === 2); count[k]++; }
  assert.ok(count[2] > Math.max(...count.filter((_, k) => k !== 2)) && Math.min(...count) > 0, count.join());
});
test('every model in the list has all its files, and the ones to open first exist', () => {
  const at = (f) => new URL(`../web/models/${f}`, import.meta.url), book = JSON.parse(readFileSync(at('models.json')));
  for (const m of [...book.models, book.kind]) {
    assert.ok(m.files.every((f) => existsSync(at(f))), m.id);
    assert.equal(m.files.reduce((n, f) => n + statSync(at(f)).size, 0), m.bytes, m.id);
  }
  for (const k of ['start', 'startWithoutGraphics', 'startPhoneWithoutGraphics']) assert.ok(book.models.some((m) => m.id === book[k]), k);
});
test('RF-DETR sees the picture stretched, the others see it whole', () => {
  assert.deepEqual(fit('detr', 576, 1152, 576), [0.5, 1]);
  assert.deepEqual(fit('yolox', 640, 1280, 640), [0.5, 0.5]);
});
test('the second look raises a likely boat, lowers a buoy, and never raises a piece of a bigger ship', () => {
  const w = { score: 1.453, none: -0.75, sureNone: -0.528, base: -0.546 }, b = { score: 0.4 };
  assert.ok(weigh(w, b, 0.02) > 0.8); assert.ok(weigh(w, b, 0.97) < 0.1);
  assert.equal(weigh(w, { ...b, part: true }, 0.02), 0.4);
  const [ship, boat] = merge([{ x: 0, y: 0, w: 400, h: 200, score: 0.9 }, { x: 50, y: 50, w: 30, h: 20, score: 0.5 }], [], 0.4);
  assert.deepEqual([ship.part, boat.part], [false, true]);
});

test('the extra looks are exactly the six zoomed-in windows, never sideways or tilted', () => {
  const f = extras(1000, 600, { far: true });
  assert.equal(f.length, 6);
  assert.ok(f.every((p) => !p.tilt), 'no window is tilted');
  // the sideways and tilted looks still exist (kept for the tests), the app just never asks for them
  assert.ok(extras(1000, 600, { far: true, turned: true }).some((p) => p.tilt === 90));
  assert.ok(extras(1000, 600, { tilted: true }).some((p) => p.tilt === 20));
});
test('with a graphics chip (budget 0) every window runs; none is left for later', () => {
  assert.equal(owedWindows(6, 0, 50, 0.4), 6);
  assert.equal(Math.floor(owedWindows(6, 0, 999, 0)), 6);
  assert.ok(owedWindows(6, 150, 400, 0) < 6); // a slow processor takes the windows in turns
});
