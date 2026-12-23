// YOLOX (Apache-2.0) on ONNX Runtime Web. Everything runs on this device.
import * as ort from './vendor/ort.webgpu.min.mjs';

const BOAT = 8; // "boat" in the COCO label list, which covers ships of every size
export const MODELS = {
  medium: { size: 640, bytes: 101259744, files: [0, 1, 2, 3, 4].map((i) => `models/yolox_m.${i}.bin`) },
  drone: { size: 640, bytes: 50654532, files: [0, 1, 2].map((i) => `models/drone.${i}.bin`) }, // half yolox_m, half our own training; stored in 16 bits
  small: { size: 640, bytes: 35858002, files: ['models/yolox_s.0.bin', 'models/yolox_s.1.bin'] },
  tiny: { size: 416, bytes: 20219662, files: ['models/yolox_tiny.0.bin'] },
};
const KIND = { size: 224, bytes: 21139008, files: ['models/kind.0.bin'] }; // tells a ship from a boat
export const sizeOf = (name) => MODELS[name].bytes + KIND.bytes;
ort.env.wasm.wasmPaths = new URL('./vendor/', import.meta.url).href;
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
ort.env.logLevel = 'error';
ort.env.webgpu.powerPreference = 'high-performance'; // laptops with two graphics chips: ask for the strong one
const breathe = () => new Promise((r) => setTimeout(r, 0)); // lets the page draw between passes

// Give up with a clear message rather than hang.
export function within(seconds, promise, message) {
  let timer;
  const late = new Promise((_, no) => { timer = setTimeout(() => no(Object.assign(new Error(message), { late: true })), seconds * 1000); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

async function download(files, progress) {
  const parts = [];
  let got = 0;
  for (const f of files) {
    const res = await fetch(new URL(f, import.meta.url));
    if (!res.ok) throw new Error(`Model file ${f} is missing`);
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await within(30, reader.read(), 'The model download stalled for 30 seconds.');
      if (done) break;
      parts.push(value); got += value.length; progress(got);
    }
  }
  const all = new Uint8Array(got);
  let at = 0;
  for (const p of parts) { all.set(p, at); at += p.length; }
  return all;
}

export class ShipDetector {
  static async load(name, progress = () => {}, processorOnly = false) {
    const bytes = await download(MODELS[name].files, progress);
    const small = await download(KIND.files, (n) => progress(MODELS[name].bytes + n));
    let err;
    for (const ep of navigator.gpu && !processorOnly ? ['webgpu', 'wasm'] : ['wasm']) {
      try {
        const d = new ShipDetector();
        d.session = await within(90, ort.InferenceSession.create(bytes, { executionProviders: [ep] }), 'The model took over 90 seconds to start.');
        d.size = MODELS[name].size;
        d.device = ep === 'webgpu' ? 'graphics chip' : 'processor';
        d.setup();
        await within(60, d.run(d.canvas, 0, 0, d.size, d.size, 0.9), 'The first check took over 60 seconds.'); // proves the device can run it
        d.kinds = await within(60, ort.InferenceSession.create(small, { executionProviders: [ep] }), 'The ship or boat model took over 60 seconds to start.');
        d.crop = Object.assign(document.createElement('canvas'), { width: KIND.size, height: KIND.size }).getContext('2d', { willReadFrequently: true });
        await within(60, d.kind(d.canvas, { x: 0, y: 0, w: 100, h: 100 }), 'The first ship or boat check took over 60 seconds.');
        return d;
      } catch (e) { err = e; }
    }
    throw err;
  }

  setup() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.canvas.height = this.size;
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    this.cells = [];
    for (const s of [8, 16, 32])
      for (let y = 0; y < this.size / s; y++) for (let x = 0; x < this.size / s; x++) this.cells.push([x, y, s]);
  }

  // tilt: turn the picture by this many degrees first, then turn the answers back
  async run(src, sx, sy, sw, sh, min, tilt = 0) {
    const a = (tilt * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a), ac = Math.abs(cos), as = Math.abs(sin);
    const tw = sw * ac + sh * as, th = sw * as + sh * ac;
    const n = this.size, r = Math.min(n / tw, n / th), c = this.ctx;
    if (src !== this.canvas) {
      c.fillStyle = 'rgb(114,114,114)'; c.fillRect(0, 0, n, n);
      c.imageSmoothingQuality = 'high';
      c.setTransform(r * cos, r * sin, -r * sin, r * cos, (tw * r) / 2, (th * r) / 2);
      c.drawImage(src, sx, sy, sw, sh, -sw / 2, -sh / 2, sw, sh);
      c.setTransform(1, 0, 0, 1, 0, 0);
    }
    const px = c.getImageData(0, 0, n, n).data, N = n * n, data = new Float32Array(3 * N);
    for (let i = 0, j = 0; i < N; i++, j += 4) { data[i] = px[j + 2]; data[i + N] = px[j + 1]; data[i + 2 * N] = px[j]; }
    const input = new ort.Tensor('float32', data, [1, 3, n, n]);
    const result = await this.session.run({ [this.session.inputNames[0]]: input });
    const out = result[this.session.outputNames[0]], v = out.data, boxes = [];
    const cols = v.length / this.cells.length, ship = cols > 6 ? 5 + BOAT : 5; // our own models know only one thing: ships
    for (let i = 0, o = 0; i < this.cells.length; i++, o += cols) {
      const score = v[o + 4] * v[o + ship];
      if (score < min) continue;
      let best = true; // a bus that looks 40% like a boat is still a bus
      for (let k = 5; k < cols; k++) if (v[o + k] > v[o + ship]) { best = false; break; }
      if (!best) continue;
      const [gx, gy, s] = this.cells[i];
      const bw = (Math.exp(v[o + 2]) * s) / r, bh = (Math.exp(v[o + 3]) * s) / r;
      const dx = ((v[o] + gx) * s) / r - tw / 2, dy = ((v[o + 1] + gy) * s) / r - th / 2;
      const w = bw * ac + bh * as, h = bw * as + bh * ac;
      boxes.push({ x: dx * cos + dy * sin + sw / 2 - w / 2 + sx, y: dy * cos - dx * sin + sh / 2 - h / 2 + sy, w, h, score });
    }
    input.dispose(); out.dispose();
    return boxes;
  }

  // How much this box looks like a ship, and how much like a boat, each 0 to 1
  async kind(src, b) {
    const n = KIND.size, N = n * n, side = Math.max(b.w, b.h) * 1.24, r = n / side, c = this.crop;
    c.setTransform(1, 0, 0, 1, 0, 0); c.fillStyle = 'rgb(114,114,114)'; c.fillRect(0, 0, n, n); c.imageSmoothingQuality = 'high';
    c.setTransform(r, 0, 0, r, n / 2 - (b.x + b.w / 2) * r, n / 2 - (b.y + b.h / 2) * r); c.drawImage(src, 0, 0);
    const px = c.getImageData(0, 0, n, n).data, data = new Float32Array(3 * N);
    for (let i = 0, j = 0; i < N; i++, j += 4) { data[i] = px[j]; data[i + N] = px[j + 1]; data[i + 2 * N] = px[j + 2]; }
    const input = new ort.Tensor('float32', data, [1, 3, n, n]), result = await this.kinds.run({ x: input });
    const v = [...result.y.data]; input.dispose(); result.y.dispose();
    return v;
  }

  // far: also look through six zoomed-in windows, which finds smaller ships but is about 7x slower
  // tilted: also try the picture turned 20 degrees each way, about 3x slower
  // turned: also look with the picture on its side, about 2x slower. From a drone a boat can point straight up the picture
  // faint: also return boxes down to this lower score, marked faint, so the tracker can check them again and again
  async detect(src, W, H, sure, { far = false, tilted = false, turned = false, faint = 0 } = {}) {
    const min = faint ? Math.min(faint, sure) : sure, whole = await this.run(src, 0, 0, W, H, min);
    let extra = [];
    for (const turn of turned ? [0, 90] : [0]) {
      if (turn) { await breathe(); extra = extra.concat(await this.run(src, 0, 0, W, H, min, turn)); }
      if (!far) continue;
      const w = W * 0.4, h = H * 0.6;
      for (const y of [0, H - h]) for (const x of [0, W * 0.3, W - w]) {
        await breathe();
        const e = W * 0.004, cut = (b) => (x > 0 && b.x < x + e) || (x + w < W - 1 && b.x + b.w > x + w - e) || (y > 0 && b.y < y + e) || (y + h < H - 1 && b.y + b.h > y + h - e);
        extra = extra.concat((await this.run(src, x, y, w, h, min, turn)).filter((b) => !cut(b))); // half a ship at a window's edge is seen whole in the next window
      }
    }
    if (tilted) for (const t of [20, -20]) { await breathe(); extra = extra.concat(await this.run(src, 0, 0, W, H, min, t)); }
    const tidy = (list) => {
      for (const b of list) {
        const x2 = Math.min(W, b.x + b.w), y2 = Math.min(H, b.y + b.h);
        b.x = Math.max(0, b.x); b.y = Math.max(0, b.y); b.w = x2 - b.x; b.h = y2 - b.y;
      }
      return list.filter((b) => b.w > 1 && b.h > 1).sort((p, q) => q.score - p.score);
    };
    return merge(tidy(whole), tidy(extra), sure);
  }
}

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
  return keep;
}
