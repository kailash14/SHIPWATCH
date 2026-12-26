// Shipwatch v2: watch several camera tabs at once, in this one tab. One shared detector
// takes the cameras in turn, so there is one model in memory however many cameras you add.
// Each camera has its own preview, its own folder, and saves a picture only when a boat is seen.
import { Engine, within } from './engine.js';
import { Tracker } from './tracker.js';
import { weigh, DEFAULTS, settingsFrom } from './decode.js';

const $ = (id) => document.getElementById(id);
const now = () => performance.now() / 1000;
const pct = (s) => `${Math.round(s * 100)}%`;
const COLOR = { Ship: '#e0218a', Boat: '#0b7fd1', Vessel: '#7a5cc8', Possible: '#5f6b76' };
const LIMIT = 30;

let engine, book, graphics = null, loading = 0, SET = { ...DEFAULTS };
const cams = [];
let nextId = 1;

const say = (t) => { $('state').textContent = t; };
const fail = (t) => { $('error').textContent = t || ''; $('error').hidden = !t; };

// ---------- models (shared by every camera) ----------
async function boot() {
  try {
    const sj = fetch('../settings.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const list = fetch('../models/models.json', { cache: 'no-cache' }).then((r) => { if (!r.ok) throw new Error('models.json is missing.'); return r.json(); });
    graphics = await navigator.gpu?.requestAdapter().catch(() => null);
    SET = settingsFrom(await sj);
    book = await list;
  } catch (e) { say('Not ready'); return fail(`The list of models could not be read. ${e.message}`); }
  await loadModel();
}
async function loadModel() {
  const mine = ++loading, phone = /Android|iPhone|iPad/i.test(navigator.userAgent);
  const id = graphics ? book.start : phone ? book.startPhoneWithoutGraphics : book.startWithoutGraphics, spec = book.models.find((m) => m.id === id);
  engine?.end(); engine = null;
  say('Loading the ship model…'); $('note').textContent = spec.note || ''; fail('');
  try {
    const e = await Engine.start(spec, { processorOnly: !graphics, progress: () => {} });
    if (mine !== loading) return e.end();
    engine = e; e.weights = spec.weigh; say('Ready. Press “Add a camera”.'); $('speed').textContent = `Runs on this device's ${e.device}`;
    e.naming = e.loadKind(book.kind).catch(() => {}).then(() => e.forget([...book.models, book.kind].flatMap((m) => m.files)));
    if (!running) schedule();
  } catch (e) { if (mine === loading) { say('Model did not load'); fail(`The ship model could not start. ${e.message}`); } }
}

// ---------- cameras ----------
$('add').onclick = async () => {
  if (!navigator.mediaDevices?.getDisplayMedia) return fail('This browser cannot record a tab. Use Chrome or Edge on a computer, on the real page — not the small preview box.');
  let stream;
  try { stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 10 }, audio: false }); }
  catch (e) { return fail(whyNot(e)); }
  const video = Object.assign(document.createElement('video'), { muted: true, playsInline: true });
  video.srcObject = stream; await video.play();
  const c = { id: nextId++, stream, video, tracker: new Tracker(), saveDir: null, saved: 0, saveLog: {}, rate: 0, busy: false, boxes: [], W: 0, H: 0, seen: 0 };
  stream.getVideoTracks()[0].addEventListener('ended', () => removeCamera(c)); // the person pressed Chrome's own “Stop sharing”
  panel(c); cams.push(c); fail('');
};

// Why a tab could not be shared, in words the person can act on
function whyNot(e) {
  const mac = /Mac/.test(navigator.platform || '') || /Macintosh|Mac OS X/.test(navigator.userAgent);
  if (e.name === 'NotAllowedError' && /system/i.test(e.message || ''))
    return mac ? 'Your Mac is not letting Chrome record the screen. Open System Settings > Privacy & Security > Screen & System Audio Recording, turn on Google Chrome, then quit Chrome completely (Cmd+Q) and open it again.'
      : 'Your computer is not letting the browser record the screen. Allow screen recording for it in the system settings, then restart the browser.';
  if (e.name === 'NotAllowedError') return 'No tab was shared. Press “Add a camera” again, choose the “Chrome Tab” section, pick the tab showing the camera, and press Share.';
  if (e.name === 'NotReadableError') return mac ? 'Chrome could not start the recording. On a Mac this usually means screen recording is not allowed yet: see System Settings > Privacy & Security > Screen & System Audio Recording, then restart Chrome.' : `The recording could not start: ${e.message}`;
  return `The recording could not start: ${e.message}`;
}
function panel(c) {
  const box = document.createElement('section'); box.className = 'cam'; box.id = `cam${c.id}`;
  box.innerHTML = `<canvas></canvas>
    <div class="bar"><b>Camera ${c.id}</b><span class="st">starting…</span></div>
    <div class="row"><button class="folder">Choose folder</button><button class="drop">Remove</button></div>`;
  c.canvas = box.querySelector('canvas'); c.ctx = c.canvas.getContext('2d'); c.status = box.querySelector('.st');
  box.querySelector('.folder').onclick = () => chooseFolder(c);
  box.querySelector('.drop').onclick = () => removeCamera(c);
  $('cams').append(box); $('empty').hidden = true;
}
async function chooseFolder(c) {
  if (!window.showDirectoryPicker) return fail('Saving to a folder needs Chrome or Edge on a computer, on the real page.');
  try { c.saveDir = await window.showDirectoryPicker({ mode: 'readwrite' }); c.saved = 0; c.saveLog = {}; status(c, 'folder ready'); } catch {}
}
function removeCamera(c) {
  c.stream?.getTracks().forEach((t) => t.stop());
  $(`cam${c.id}`)?.remove();
  cams.splice(cams.indexOf(c), 1);
  if (!cams.length) $('empty').hidden = false;
}
function status(c, extra) {
  const parts = [`${c.saved} saved`];
  if (c.rate) parts.push(`${c.rate.toFixed(1)} looks/s`);
  if (!c.saveDir) parts.push('no folder yet');
  if (extra) parts.push(extra);
  c.status.textContent = parts.join(' · ');
}

// ---------- the shared detector, taking cameras in turn ----------
let running = false, turn = 0;
async function schedule() {
  running = true;
  while (engine) {
    const ready = cams.filter((c) => !c.busy && c.video.readyState >= 2 && c.video.videoWidth);
    if (!ready.length) { await wait(60); continue; }
    const c = ready[turn++ % ready.length];
    await look(c);
    await wait(0);
  }
  running = false;
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function look(c) {
  c.busy = true;
  const e = engine, t0 = now();
  try {
    const v = c.video, k = Math.min(1, 1280 / Math.max(v.videoWidth, v.videoHeight));
    const W = Math.round(v.videoWidth * k), H = Math.round(v.videoHeight * k);
    const clean = draw2(v, W, H);                 // a clean copy of the picture, for saving
    const bmp = await createImageBitmap(clean);
    const seen = await within(LIMIT, e.look(bmp, W, H, { sure: e.weights ? e.weights.clear : SET.fallbackLevel, faint: e.weights ? e.weights.floor : 0, budget: e.device === 'graphics chip' ? 0 : 250, far: true }), 'A camera check took too long.');
    if (e !== engine) return;
    const w = e.names && e.weights; c.tracker.rules.min = SET.level; c.tracker.rules.weigh = w ? (b, none) => weigh(w, b, none) : null;
    const found = c.tracker.update(seen.boxes, W, t0, { clock: now(), done: seen.done, left: seen.left });
    if (e.names) {
      await e.naming;
      const ask = [...new Set([...found.map((a) => a.track), ...c.tracker.tracks.filter((t) => t.seen === t0 && t.asked < 3)])].slice(0, w ? 8 : 4);
      const votes = ask.length ? await e.kind(ask.map((t) => t.box)) : [];
      ask.forEach((t, i) => c.tracker.vote(t, ...votes[i]));
    }
    c.W = W; c.H = H; c.seen = t0;
    const thr = e.weights ? SET.level : SET.fallbackLevel;
    c.boxes = seen.boxes.filter((b) => b.score >= thr).map((b) => ({ ...b, kind: b.track && (b.track.level || b.track.asked) ? Tracker.kind(b.track) : 'Vessel' }));
    paint(c, clean);
    for (const a of found) await saveFrame(c, clean, W, H, a);
    c.rate = c.rate ? c.rate * 0.7 + 0.3 / (now() - t0) : 1 / (now() - t0);
    status(c);
  } catch (err) { if (e === engine) status(c, 'error'); }
  finally { c.busy = false; }
}

const scratch = document.createElement('canvas');
function draw2(src, W, H) {
  if (scratch.width !== W || scratch.height !== H) { scratch.width = W; scratch.height = H; }
  scratch.getContext('2d').drawImage(src, 0, 0, W, H);
  return scratch;
}
function paint(c, clean) {
  if (c.canvas.width !== c.W || c.canvas.height !== c.H) { c.canvas.width = c.W; c.canvas.height = c.H; }
  const pen = c.ctx, u = c.W / 640;
  pen.drawImage(clean, 0, 0);
  pen.font = `700 ${15 * u}px system-ui, sans-serif`; pen.lineWidth = 3 * u;
  for (const b of [...c.boxes].sort((p, q) => q.w - p.w)) {
    pen.setLineDash([]); pen.strokeStyle = COLOR[b.kind] || COLOR.Vessel; pen.strokeRect(b.x, b.y, b.w, b.h);
    const text = `${b.kind} ${pct(b.score)}`, w = pen.measureText(text).width + 10 * u, h = 22 * u;
    const x = Math.max(0, Math.min(c.W - w, b.x)), y = b.y > h ? b.y - h : b.y + b.h;
    pen.fillStyle = COLOR[b.kind] || COLOR.Vessel; pen.fillRect(x, y, w, h);
    pen.fillStyle = '#fff'; pen.fillText(text, x + 5 * u, y + 16 * u);
  }
}

// Save the clean picture (no boxes) of one capture into this camera's folder, with its box in boxes.json.
async function saveFrame(c, clean, W, H, a) {
  if (!c.saveDir) return;
  a.kind ||= Tracker.kind(a.track);
  try {
    const blob = await new Promise((r) => clean.toBlob(r, 'image/jpeg', 0.92));
    if (!blob) return;
    const t = new Date(), name = `${t.toISOString().replace(/[:.]/g, '-')}_${a.kind}_${pct(a.score)}.jpg`;
    const put = async (n, data) => { const h = await c.saveDir.getFileHandle(n, { create: true }), w = await h.createWritable(); await w.write(data); await w.close(); };
    await put(name, blob);
    c.saveLog[name] = { kind: a.kind, score: +a.score.toFixed(3), box: [Math.round(a.box.x), Math.round(a.box.y), Math.round(a.box.w), Math.round(a.box.h)], w: W, h: H };
    await put('boxes.json', JSON.stringify(c.saveLog));
    c.saved++;
  } catch { c.saveDir = null; status(c, 'folder lost — choose it again'); }
}

window.shipwatch = { cams, addFor: (video) => { // test hook: add a camera from a given video element
  const c = { id: nextId++, stream: { getTracks: () => [], getVideoTracks: () => [{ addEventListener() {} }] }, video, tracker: new Tracker(), saveDir: null, saved: 0, saveLog: {}, rate: 0, busy: false, boxes: [], W: 0, H: 0, seen: 0 };
  panel(c); cams.push(c); return c;
}, saveFrame, draw2 };

boot();
