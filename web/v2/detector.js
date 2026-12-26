// Runs the models. Used inside worker.js, so the page stays smooth; also works straight in the page.
import * as ort from '../vendor/ort.webgpu.min.mjs';
import { fit, recognise, decode, tables, namesIn, extras, Rota, cutOff, tidy, merge } from './decode.js';

ort.env.wasm.wasmPaths = new URL('../vendor/', import.meta.url).href;
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
ort.env.logLevel = 'error';
ort.env.webgpu.powerPreference = 'high-performance'; // laptops with two graphics chips: ask for the strong one

const KIND = 224; // picture size of the ship-or-boat model
const canvas = (w, h) => (self.OffscreenCanvas ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h }));
const sheet = (w, h) => canvas(w, h).getContext('2d', { willReadFrequently: true });

// Give up with a clear message rather than hang.
export function within(seconds, promise, message) {
  let timer;
  const late = new Promise((_, no) => { timer = setTimeout(() => no(Object.assign(new Error(message), { late: true })), seconds * 1000); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

// Model files keep their contents in their name, so a copy kept on this device is always the right one.
async function keptCopies() { try { return await caches.open('shipwatch-models'); } catch { return null; } }
async function download(files, progress) {
  const box = await keptCopies(), got = files.map(() => 0);
  const parts = await Promise.all(files.map(async (f, i) => {
    const url = new URL(`../models/${f}`, import.meta.url).href;
    const kept = await box?.match(url).catch(() => null);
    const res = kept || await within(30, fetch(url), 'The model download did not start within 30 seconds.');
    if (!res.ok) throw new Error(`Model file ${f} is missing.`);
    const reader = res.body.getReader(), list = [];
    for (;;) {
      const { done, value } = await within(30, reader.read(), 'The model download stalled for 30 seconds.');
      if (done) break;
      list.push(value); got[i] += value.length; progress(got.reduce((a, b) => a + b));
    }
    const part = join(list);
    if (!kept) box?.put(url, new Response(part)).catch(() => {}); // no room: it is simply downloaded again next time
    return part;
  }));
  return join(parts);
}
function join(list) {
  const all = new Uint8Array(list.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of list) { all.set(p, at); at += p.length; }
  return all;
}
export async function forget(files) { // drops copies of models the app no longer has
  const box = await keptCopies(), want = new Set(files.map((f) => new URL(`../models/${f}`, import.meta.url).href));
  for (const r of await box?.keys().catch(() => []) || []) if (!want.has(r.url)) box.delete(r);
}

export class ShipDetector {
  // spec: one entry of models.json, or { data } with the bytes of a model file the person opened
  static async load(spec, progress = () => {}, processorOnly = false) {
    const bytes = spec.data ? new Uint8Array(spec.data) : await download(spec.files, progress);
    const names = namesIn(bytes);
    let err;
    for (const ep of navigator.gpu && !processorOnly ? ['webgpu', 'wasm'] : ['wasm']) {
      try {
        const d = new ShipDetector();
        d.ep = ep; d.device = ep === 'webgpu' ? 'graphics chip' : 'processor';
        if (ep === 'webgpu' && !await navigator.gpu.requestAdapter()) throw new Error('No graphics chip can be used.');
        d.session = await within(90, ort.InferenceSession.create(bytes, { executionProviders: [ep] }), 'The model took over 90 seconds to start.');
        const input = d.session.inputMetadata[0], shape = input.shape;
        if (input.type !== 'float32') throw new Error('This model needs a special number format. Export it with normal (32-bit) input.');
        d.size = typeof shape[3] === 'number' && shape[3] > 0 ? shape[3] : 640;
        if (typeof shape[2] === 'number' && shape[2] > 0 && shape[2] !== d.size) throw new Error('This model needs a picture that is not square, which Shipwatch cannot give it.');
        d.sheet = sheet(d.size, d.size); d.numbers = new Float32Array(3 * d.size * d.size); d.rota = new Rota();
        // A practice run proves that a graphics chip can do it. A processor always can, so there it is skipped when the file states its answer's shape
        let shapes = d.session.outputMetadata.map((o) => o.shape || []);
        if (ep === 'webgpu' || !shapes.every((o) => o.length && o.every((n) => typeof n === 'number' && n > 0))) {
          const out = await within(60, d.ask(), 'The first check took over 60 seconds.');
          shapes = out.map((t) => t.dims); for (const t of out) t.dispose();
        }
        d.how = recognise(shapes, d.size, names, spec.ship);
        d.colours = tables(d.how.family);
        return d;
      } catch (e) { err = e; }
    }
    throw err;
  }
  async ask() {
    const input = new ort.Tensor('float32', this.numbers, [1, 3, this.size, this.size]);
    const result = await this.session.run({ [this.session.inputNames[0]]: input });
    input.dispose();
    return this.session.outputNames.map((n) => result[n]);
  }

  // The second, small model: tells a ship from a boat. Loaded after the first, so watching can start sooner
  async loadKind(spec) {
    const bytes = await download(spec.files, () => {});
    const s = await within(60, ort.InferenceSession.create(bytes, { executionProviders: [this.ep] }), 'The ship or boat model took over 60 seconds to start.');
    this.crop = sheet(KIND, KIND); this.kinds = s;
  }
  // How much each box looks like a ship, and how much like a boat, each 0 to 1
  async kind(boxes) {
    const n = KIND, N = n * n, c = this.crop, all = [];
    for (const b of boxes) {
      const side = Math.max(b.w, b.h) * 1.24, r = n / side;
      c.setTransform(1, 0, 0, 1, 0, 0); c.fillStyle = 'rgb(114,114,114)'; c.fillRect(0, 0, n, n); c.imageSmoothingQuality = 'high';
      c.setTransform(r, 0, 0, r, n / 2 - (b.x + b.w / 2) * r, n / 2 - (b.y + b.h / 2) * r); c.drawImage(this.frame.canvas, 0, 0);
      const px = c.getImageData(0, 0, n, n).data, data = new Float32Array(3 * N);
      for (let i = 0, j = 0; i < N; i++, j += 4) { data[i] = px[j]; data[i + N] = px[j + 1]; data[i + 2 * N] = px[j + 2]; }
      const input = new ort.Tensor('float32', data, [1, 3, n, n]), result = await this.kinds.run({ x: input });
      all.push([...result.y.data]); input.dispose(); result.y.dispose();
    }
    return all;
  }

  // One look through one window p = { x, y, w, h, tilt } of the picture.
  // tilt: turn it by this many degrees first, then turn the answers back
  async run(p, min) {
    const a = ((p.tilt || 0) * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a), ac = Math.abs(cos), as = Math.abs(sin);
    const tw = p.w * ac + p.h * as, th = p.w * as + p.h * ac, n = this.size, [rx, ry] = fit(this.how.family, n, tw, th), c = this.sheet, N = n * n, data = this.numbers;
    c.fillStyle = 'rgb(114,114,114)'; c.fillRect(0, 0, n, n); c.imageSmoothingQuality = 'high';
    c.setTransform(rx * cos, ry * sin, -rx * sin, ry * cos, (tw * rx) / 2, (th * ry) / 2);
    c.drawImage(this.frame.canvas, p.x, p.y, p.w, p.h, -p.w / 2, -p.h / 2, p.w, p.h);
    c.setTransform(1, 0, 0, 1, 0, 0);
    const px = c.getImageData(0, 0, n, n).data;
    this.colours.forEach(({ from, table }, k) => { for (let i = k * N, j = from, end = i + N; i < end; i++, j += 4) data[i] = table[px[j]]; });
    const out = await this.ask(), found = decode(this.how, out.map((t) => t.data), n, min);
    for (const t of out) t.dispose();
    return found.map((f) => {
      const bw = f.w / rx, bh = f.h / ry, dx = f.cx / rx - tw / 2, dy = f.cy / ry - th / 2, w = bw * ac + bh * as, h = bw * as + bh * ac;
      return { x: dx * cos + dy * sin + p.w / 2 - w / 2 + p.x, y: dy * cos - dx * sin + p.h / 2 - h / 2 + p.y, w, h, score: f.score };
    });
  }

  // sure: the score a box needs. faint: also return boxes down to this lower score, marked faint
  // budget: milliseconds this look may take. It then does the whole picture and as many extra looks as fit; a slow device
  // still gets one extra look every second time. 0 does all of them
  // Returns the boxes, and which windows were done and left for later, so a ship in one left for later does not count as missed
  async look(picture, W, H, { sure = 0.3, faint = 0, budget = 0, ...which } = {}) {
    const f = this.frame;
    if (!f || f.canvas.width !== W || f.canvas.height !== H) this.frame = sheet(W, H);
    this.frame.drawImage(picture, 0, 0, W, H); picture.close?.();
    const min = faint ? Math.min(faint, sure) : sure, t0 = performance.now();
    const whole = tidy(await this.run({ x: 0, y: 0, w: W, h: H }, min), W, H), took = performance.now() - t0;
    this.pass = this.pass ? this.pass * 0.8 + took * 0.2 : took;
    const list = extras(W, H, which);
    this.owed = Math.min(list.length, budget ? (this.owed || 0) % 1 + Math.max(0.5, budget / this.pass - 1) : list.length);
    let extra = [];
    const chosen = this.rota.next(list, Math.floor(this.owed));
    for (const i of chosen) {
      const p = list[i], more = (await this.run(p, min)).filter((b) => p.w === W || !cutOff(b, p, W, H));
      this.rota.tell(i, merge(whole, more, 0).length > whole.length);
      extra = extra.concat(more);
    }
    const flat = (is) => is.map((i) => list[i]).filter((p) => !p.tilt);
    return { boxes: merge(whole, tidy(extra, W, H), sure), done: flat(chosen), left: flat([...list.keys()].filter((i) => !chosen.includes(i))), looks: 1 + chosen.length };
  }
}
