// Turns any supported model's raw answer into boxes. No drawing, no model runner, so it can be tested alone.
// Which kind of model it is gets worked out from the shape of its answer, so new weights need no code change.
const RGB = (k, mean = [0, 0, 0], std = [1, 1, 1]) => ({ order: [0, 1, 2], k, mean, std });
const FAMILY = {
  yolox: { order: [2, 1, 0], k: 1, mean: [0, 0, 0], std: [1, 1, 1] },              // [1, cells, 5 + kinds]
  yolo: RGB(1 / 255),                                                              // YOLOv8 to v12: [1, 4 + kinds, cells]
  end: RGB(1 / 255),                                                               // YOLOv10, YOLO26: [1, 300, 6], already tidied
  detr: RGB(1 / 255, [0.485, 0.456, 0.406], [0.229, 0.224, 0.225]),                // RF-DETR: boxes [1, 300, 4] and scores [1, 300, kinds]
};
const WORDS = /\b(boat|ship|vessel|jet ?-?ski|ferry|yacht|barge|tanker|cargo|canoe|kayak|dinghy|warship|sailboat)s?\b/i;

export const cellsOf = (size) => [8, 16, 32].reduce((n, s) => n + (size / s) ** 2, 0);

// shapes: the size of each answer, in order. names: the model's own list of what it knows, if it has one
export function recognise(shapes, size, names = null, ship = null) {
  const cells = cellsOf(size), pick = (kinds) => ship || shipKinds(kinds, names);
  if (shapes.length > 1) {
    const box = shapes.findIndex((s) => s.length === 3 && s[2] === 4), say = shapes.findIndex((s, i) => i !== box && s.length === 3 && s[1] === shapes[box]?.[1]);
    if (box >= 0 && say >= 0) return { family: 'detr', box, say, kinds: shapes[say][2], ship: pick(shapes[say][2]) };
  }
  const [, a, b] = shapes[0];
  if (shapes[0].length === 3) {
    if (a === cells && b > 5) return { family: 'yolox', kinds: b - 5, ship: pick(b - 5) };
    if (b === cells && a > 4) return { family: 'yolo', kinds: a - 4, ship: pick(a - 4) };
    if (b === 6 && a <= 1000) return { family: 'end', kinds: 0, ship: pick(names ? Object.keys(names).length : 80) };
  }
  throw new Error(`This model's answer has a shape Shipwatch does not know: ${shapes.map((s) => s.join(' x ')).join(' and ')}.`);
}
function shipKinds(kinds, names) {
  const named = names ? Object.keys(names).filter((k) => WORDS.test(names[k])).map(Number) : [];
  if (named.length) return named;
  if (kinds === 1) return [0];
  if (kinds === 80) return [8];              // "boat" in the usual COCO list
  if (kinds === 90 || kinds === 91) return [9]; // "boat" in the longer COCO list
  throw new Error(`This model knows ${kinds} kinds of thing, but not which ones are ships. Add it with tools/add_model.py and --ship.`);
}

// How to turn 0-255 picture values into what the model expects, as one table for each colour
export function tables(family) {
  const f = FAMILY[family];
  return f.order.map((from) => ({ from, table: Float32Array.from({ length: 256 }, (_, v) => (v * f.k - f.mean[from]) / f.std[from]) }));
}

// Boxes in the model's own square picture: centre, width, height and score
export function decode(how, outs, size, min) {
  const { family, ship } = how, found = [], add = (cx, cy, w, h, score) => found.push({ cx, cy, w, h, score });
  const isShip = (k) => ship.includes(k);
  if (family === 'yolox') {
    const v = outs[0], cols = how.kinds + 5;
    let o = 0;
    for (const s of [8, 16, 32]) for (let y = 0, n = size / s; y < n; y++) for (let x = 0; x < n; x++, o += cols) {
      if (v[o + 4] < min) continue;
      const k = top(v, o + 5, how.kinds, 1); // a bus that looks 40% like a boat is still a bus
      const score = v[o + 4] * v[o + 5 + k];
      if (score >= min && isShip(k)) add((v[o] + x) * s, (v[o + 1] + y) * s, Math.exp(v[o + 2]) * s, Math.exp(v[o + 3]) * s, score);
    }
  } else if (family === 'yolo') {
    const v = outs[0], n = v.length / (how.kinds + 4);
    for (let i = 0; i < n; i++) {
      let some = false;
      for (const k of ship) if (v[(4 + k) * n + i] >= min) some = true;
      if (!some) continue;
      const k = top(v, 4 * n + i, how.kinds, n);
      if (isShip(k)) add(v[i], v[n + i], v[2 * n + i], v[3 * n + i], v[(4 + k) * n + i]);
    }
  } else if (family === 'end') {
    const v = outs[0];
    for (let o = 0; o < v.length; o += 6) if (v[o + 4] >= min && isShip(v[o + 5])) add((v[o] + v[o + 2]) / 2, (v[o + 1] + v[o + 3]) / 2, v[o + 2] - v[o], v[o + 3] - v[o + 1], v[o + 4]);
  } else {
    const b = outs[how.box], v = outs[how.say], n = how.kinds, floor = Math.log(min / (1 - min));
    for (let i = 0; i * n < v.length; i++) {
      const k = top(v, i * n, n, 1), s = v[i * n + k], o = i * 4;
      if (s >= floor && isShip(k)) add(b[o] * size, b[o + 1] * size, b[o + 2] * size, b[o + 3] * size, 1 / (1 + Math.exp(-s)));
    }
  }
  return found;
}
function top(v, from, count, step) {
  let best = 0;
  for (let k = 1; k < count; k++) if (v[from + k * step] > v[from + best * step]) best = k;
  return best;
}

// The list of things a model knows, which some makers (Ultralytics) write at the end of the file
export function namesIn(bytes) {
  const text = new TextDecoder('latin1').decode(bytes.subarray(Math.max(0, bytes.length - 60000)));
  const m = text.match(/\{0: ['"][^{}]*\}/);
  if (!m) return null;
  return Object.fromEntries([...m[0].matchAll(/(\d+): (['"])(.*?)\2/g)].map((x) => [x[1], x[3]]));
}

// ---------- which looks to take ----------
// Besides the whole picture there are extra looks: six zoomed-in windows for small ships, and turned pictures.
// far: the windows. turned: everything again with the picture on its side. tilted: turned 20 degrees each way
export function extras(W, H, { far = false, turned = false, tilted = false } = {}) {
  const list = [], w = W * 0.4, h = H * 0.6;
  for (const tilt of turned ? [0, 90] : [0]) {
    if (tilt) list.push({ x: 0, y: 0, w: W, h: H, tilt });
    if (far) for (const y of [0, H - h]) for (const x of [0, W * 0.3, W - w]) list.push({ x, y, w, h, tilt });
  }
  if (tilted) for (const tilt of [20, -20]) list.push({ x: 0, y: 0, w: W, h: H, tilt });
  return list;
}

// Live video cannot wait for every extra look, so it takes a few each time, in turn.
// Looks that lately found something the whole picture missed come round more often.
// ---------- fixed site settings, shared by both pages ----------
// The numbers come from settings.json; if it is missing or broken these are used. Nothing here is shown on screen.
export const DEFAULTS = { level: 0.40, fallbackLevel: 0.30, faintSec: 4, confirmSec: 1, ackSec: 0, nearPct: 25, veryNearPct: 50, looksPerSecondNeeded: 2 };
export function settingsFrom(json) {
  const s = { ...DEFAULTS };
  if (json && typeof json === 'object') for (const k of Object.keys(DEFAULTS)) if (typeof json[k] === 'number' && isFinite(json[k])) s[k] = json[k];
  return s;
}
// Old versions saved a model, a level and look switches. Keep only the operator's own conveniences; never the rest.
const SAVED_OK = ['sound', 'mail1', 'mail2', 'mail3'];
export function keepSaved(old) {
  const o = {};
  if (old && typeof old === 'object') for (const k of SAVED_OK) if (k in old) o[k] = old[k];
  return o;
}

// How many of the extra windows to run this look. With a graphics chip (budget 0) it is every one, so no
// window is ever left for later. On the processor, as many as the time budget allows, at least one every second time.
export function owedWindows(listLen, budget, pass, prev = 0) {
  return Math.min(listLen, budget ? (prev % 1) + Math.max(0.5, budget / pass - 1) : listLen);
}

export class Rota {
  constructor() { this.key = ''; }
  next(list, count) {
    const key = JSON.stringify(list);
    if (key !== this.key) { this.key = key; this.waited = list.map((_, i) => 1 + i / 100); this.useful = list.map(() => 0); }
    const order = list.map((_, i) => i).sort((a, b) => this.worth(b) - this.worth(a)).slice(0, count);
    for (const i of list.keys()) this.waited[i] = order.includes(i) ? 0 : this.waited[i] + 1;
    return order;
  }
  worth(i) { return this.waited[i] * (this.useful[i] > 0 ? 3 : 1); }
  tell(i, found) { this.useful[i] = found ? 5 : Math.max(0, this.useful[i] - 1); }
}

export const cutOff = (b, p, W, H) => { // half a ship at a window's edge is seen whole in the next window
  const e = W * 0.004;
  return (p.x > 0 && b.x < p.x + e) || (p.x + p.w < W - 1 && b.x + b.w > p.x + p.w - e) || (p.y > 0 && b.y < p.y + e) || (p.y + p.h < H - 1 && b.y + b.h > p.y + p.h - e);
};
export function tidy(list, W, H) {
  for (const b of list) {
    const x2 = Math.min(W, b.x + b.w), y2 = Math.min(H, b.y + b.h);
    b.x = Math.max(0, b.x); b.y = Math.max(0, b.y); b.w = x2 - b.x; b.h = y2 - b.y;
  }
  return list.filter((b) => b.w > 1 && b.h > 1).sort((p, q) => q.score - p.score);
}

// RF-DETR is meant to see the picture stretched to its square; the others see it whole, with grey bars
export const fit = (family, size, w, h) => (family === 'detr' ? [size / w, size / h] : Array(2).fill(Math.min(size / w, size / h)));

// Every ship the whole-picture look found stays, even a big one behind a small one.
// The zoomed and turned looks only add ships that are not already boxed.
export function merge(whole, extra, sure = 0) {
  const keep = [];
  const both = (k, b) => Math.max(0, Math.min(k.x + k.w, b.x + b.w) - Math.max(k.x, b.x)) * Math.max(0, Math.min(k.y + k.h, b.y + b.h) - Math.max(k.y, b.y));
  const same = (k, b) => { const o = both(k, b); return o / (k.w * k.h + b.w * b.h - o) > 0.45; };
  const inside = (k, b) => both(k, b) > 0.7 * Math.min(k.w * k.h, b.w * b.h);
  for (const b of whole) if (b.score >= sure && !keep.some((k) => same(k, b))) keep.push(b);
  for (const b of extra) if (b.score >= sure && !keep.some((k) => same(k, b) || inside(k, b))) keep.push(b);
  for (const b of [...whole, ...extra]) // faint ones last, so they can never hide a clear one
    if (b.score < sure && !keep.some((k) => same(k, b) || inside(k, b))) keep.push(Object.assign(b, { faint: true }));
  for (const b of keep) b.part = keep.some((k) => k !== b && k.score >= sure && k.w * k.h > 3 * b.w * b.h && both(k, b) > 0.85 * b.w * b.h); // a lifeboat, or a piece of a bigger ship
  return keep;
}

// A second opinion on a box: the model's own score weighed with how sure the second look is that this is no vessel (none, 0 to 1).
// t: the weights, from models.json. They were fitted on photos kept out of training
export function weigh(t, b, none = 0.3) {
  const lo = (p) => { const q = Math.min(0.9999, Math.max(0.0001, p)); return Math.log(q / (1 - q)); }, n = lo(none), raw = b.raw ?? b.score;
  const s = 1 / (1 + Math.exp(-(t.score * lo(raw) + t.none * n + t.sureNone * Math.max(0, n - 1.5) + t.base)));
  return b.part ? Math.min(s, raw) : s;
}
