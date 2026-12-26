import { Engine, within } from './engine.js';
import { Tracker } from './tracker.js';
import { weigh, DEFAULTS, settingsFrom, keepSaved } from './decode.js';

const $ = (id) => document.getElementById(id);
const view = $('view'), pen = view.getContext('2d');
const title = (a) => ({ 1: `${a.kind} detected`, 2: `${a.kind} close`, 3: `Urgent: ${a.kind.toLowerCase()}` })[a.level];
const COLOR = { Ship: '#e0218a', Boat: '#0b7fd1', Vessel: '#7a5cc8', Possible: '#5f6b76' };
const pct = (s) => `${Math.round(s * 100)}%`;
const now = () => performance.now() / 1000;
const clock = () => (source?.show ? source.show.currentTime : now()); // a saved video is judged by its own time, however fast it plays here
const stamp = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

let engine, source, run = 0, held = false, open = null, waiting = [], canSend = false, audio;
const tracker = new Tracker();

// ---------- fixed settings (from settings.json, these as the fallback) and a few remembered conveniences ----------
let SET = { ...DEFAULTS };
const FIELDS = ['sound', 'mail1', 'mail2', 'mail3']; // the rest is fixed and never taken from old saved choices
let saved = {};
try { saved = keepSaved(JSON.parse(localStorage.getItem('shipwatch4') || localStorage.getItem('shipwatch3') || localStorage.getItem('shipwatch2') || '{}')); } catch {}
const keep = () => { try { localStorage.setItem('shipwatch4', JSON.stringify(saved)); } catch {} };
for (const f of FIELDS) {
  const e = $(f), key = e.type === 'checkbox' ? 'checked' : 'value';
  if (f in saved) e[key] = saved[f];
  e.addEventListener('input', () => { saved[f] = e[key]; keep(); });
}
function apply() { // the fixed detection rules; nothing on screen changes them
  tracker.rules.min = SET.level;
  tracker.rules.faintSec = SET.faintSec; tracker.rules.confirmSec = SET.confirmSec;
  tracker.rules.ackSec = SET.ackSec; tracker.rules.nearPct = SET.nearPct; tracker.rules.veryNearPct = SET.veryNearPct;
}
const fail = (t) => { $('error').textContent = t; $('error').hidden = !t; };

// ---------- one always-visible status line about this computer ----------
let reduced = false, tooSlow = false, videoLost = false, gpuTimer = 0;
function setStatus(msg) {
  if (msg) { $('state').textContent = msg; return; }
  let t;
  if (!engine) t = 'Loading the ship model…';
  else if (videoLost) t = 'Video lost. Trying to reconnect…';
  else if (reduced || engine.device !== 'graphics chip') t = 'Reduced mode: no graphics chip. Small and distant ships may be missed.';
  else if (!source) t = 'Ready. All checks on.';
  else if (tooSlow && source.video && !source.show) t = 'This computer is too slow for all checks. Ships may be missed.';
  else t = 'Watching. All checks on.';
  $('state').textContent = t;
}
const say = setStatus; // detections no longer write here; the status line stays put

// ---------- model: chosen by itself from models/models.json; no on-screen choice ----------
let book, graphics = null, loading = 0;
async function boot() {
  try {
    const sj = fetch('settings.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const list = fetch('models/models.json', { cache: 'no-cache' }).then((r) => { if (!r.ok) throw new Error('models.json is missing.'); return r.json(); });
    graphics = await navigator.gpu?.requestAdapter().catch(() => null);
    SET = settingsFrom(await sj);
    book = await list;
  } catch (e) { setStatus('Not ready'); return fail(`The list of models could not be read. ${e.message}`); }
  apply();
  loadModel();
  wakeScreen();
}
const phone = /Android|iPhone|iPad/i.test(navigator.userAgent);
const pickId = (processorOnly) => (processorOnly || !graphics ? (phone ? book.startPhoneWithoutGraphics : book.startWithoutGraphics) : book.start);
async function loadModel(processorOnly = !graphics) {
  const mine = ++loading, spec = book.models.find((m) => m.id === pickId(processorOnly));
  engine?.end(); engine = null; source?.scout?.pause();
  setStatus('Loading the ship model…'); $('bar').hidden = false; $('bar').value = 0;
  try {
    const e = await Engine.start(spec, { processorOnly, progress: (n) => { if (mine === loading) $('bar').value = Math.min(1, n / spec.bytes); } });
    if (mine !== loading) return e.end();
    engine = e; e.weights = spec.weigh; $('bar').hidden = true;
    $('speed').textContent = `Runs on this device's ${e.device}`;
    e.naming = e.loadKind(book.kind).catch(() => {}).then(() => e.forget([...book.models, book.kind].flatMap((m) => m.files)));
    setStatus(); recheck();
  } catch (e) {
    if (mine !== loading) return;
    $('bar').hidden = true; setStatus('Model did not load'); fail(`The ship model could not start. ${e.message}`);
  }
}
// The graphics chip stopped mid-run: drop to the processor model, say so, sound the alarm once, retry the chip every 60s.
function gpuLost() {
  if (reduced) return;
  reduced = true; if ($('sound').checked) siren(2);
  loadModel(true); setStatus();
  if (!gpuTimer) gpuTimer = setInterval(tryGpu, 60000);
}
async function tryGpu() {
  if (!graphics || !reduced) return;
  try {
    const spec = book.models.find((m) => m.id === book.start);
    const e = await Engine.start(spec, { processorOnly: false });
    if (e.device !== 'graphics chip') return e.end();           // still no chip; keep the processor model running
    e.weights = spec.weigh; e.naming = e.loadKind(book.kind).catch(() => {});
    engine?.end(); engine = e; reduced = false; clearInterval(gpuTimer); gpuTimer = 0;
    $('speed').textContent = `Runs on this device's ${e.device}`; setStatus(); recheck();
  } catch {}
}

// ---------- sources ----------
let wl = null;
async function wakeScreen() { try { wl = await navigator.wakeLock?.request('screen'); } catch {} }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') wakeScreen(); });
async function reconnectCamera() { // a live camera dropped: get it back without a click
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
    source.stream.getTracks().forEach((t) => t.stop());
    source.stream = stream; source.video.srcObject = stream; await source.video.play();
  } catch {}
}
function stop() {
  run++;
  if (source?.stream) source.stream.getTracks().forEach((t) => t.stop());
  if (source?.url) URL.revokeObjectURL(source.url);
  for (const v of [source?.video, source?.show]) if (v) { v.pause(); v.srcObject = null; v.removeAttribute('src'); }
  source = null; held = false; slow = false; waiting = []; heard.clear(); speech?.cancel(); counted = none(); tracker.reset(); hideAlert();
  $('pause').disabled = $('stop').disabled = true; $('pause').textContent = 'Pause'; $('empty').hidden = false; $('seek').hidden = true;
  videoLost = false; tooSlow = false; if (engine) setStatus();
}
async function start(make) {
  stop(); fail(''); wakeAudio();
  const mine = run;
  try {
    const s = await make();
    if (mine !== run) { s.stream?.getTracks().forEach((t) => t.stop()); return; }
    source = s; $('empty').hidden = true; $('stop').disabled = false; $('pause').disabled = !!s.still;
    if (engine) setStatus(); wakeScreen();
    if (s.show) { $('seek').hidden = false; $('seek').max = s.show.duration || 0; rescout(0); }
    if (!s.still) paint(mine);
    s.still ? look() : loop(mine);
  } catch (e) {
    if (mine !== run) return;
    fail(e.name === 'NotAllowedError' ? 'The camera is blocked. Allow camera access for this page, or open a photo or video instead.'
      : e.name === 'NotFoundError' ? 'No camera was found. Open a photo or video instead.' : e.message);
  }
}
// The picture a video holds right now, with that picture's own time. The video's clock can be up to a quarter second ahead of it
function frameOf(v) {
  try { const pic = new VideoFrame(v); return { pic, at: pic.timestamp / 1e6, done: () => pic.close() }; } catch { return { pic: v, at: v.currentTime, done() {} }; }
}
function newVideo() { return Object.assign(document.createElement('video'), { muted: true, playsInline: true, preload: 'auto' }); }

if (/Android|iPhone|iPad/i.test(navigator.userAgent)) $('snap-label').hidden = false;
$('camera').onclick = () => start(async () => {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('This page cannot use the camera here. Run the installed copy, or open a photo or video.');
  const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
  const video = newVideo(); video.srcObject = stream; await video.play();
  return { video, stream };
});
$('snap').onchange = $('file').onchange = (e) => {
  const file = e.target.files[0]; e.target.value = '';
  if (file) openFile(file);
};
$('sample').onclick = () => start(async () => {
  const res = await fetch('sample.mp4');
  if (!res.ok) throw new Error('The sample clip is missing.');
  return openVideo(await res.blob());
});
async function openVideo(blob) {
  const url = URL.createObjectURL(blob), video = newVideo(), show = newVideo(); video.src = show.src = url;
  try { await Promise.all([video.play(), show.play()]); if (!video.videoWidth) throw 0; } catch {
    URL.revokeObjectURL(url);
    throw new Error('This browser cannot play this video. Drones often save HEVC (H.265). Convert it to MP4 with H.264, for example with the free program HandBrake, then open it again.');
  }
  video.pause(); show.pause(); show.currentTime = 0;
  return { video, scout: video, show, url };
}
function openFile(file) {
  start(async () => {
    if (file.type.startsWith('video/') || /\.(mp4|mov|m4v|mkv|avi|webm|ts|mts)$/i.test(file.name)) return openVideo(file);
    const url = URL.createObjectURL(file), still = new Image(); still.src = url;
    try { await still.decode(); } catch { URL.revokeObjectURL(url); throw new Error('This file could not be opened. Use a JPG or PNG photo, or an MP4 video.'); }
    return { still, url };
  });
}
$('stage').ondragover = (e) => e.preventDefault();
$('stage').ondrop = (e) => { e.preventDefault(); if (e.dataTransfer.files[0]) openFile(e.dataTransfer.files[0]); };
$('stop').onclick = stop;
$('pause').onclick = () => { source?.over ? (jump(0), resume()) : held ? resume() : (hold(), say('Paused')); };
function hold() { held = true; (source?.show || source?.video)?.pause(); $('pause').textContent = 'Continue'; }
function resume() {
  if (!source?.video || !held) return;
  held = false; $('pause').textContent = 'Pause'; setStatus();
  if (source.stream) { // time spent stopped must not make a tracked ship look lost
    const t = now(); for (const k of tracker.tracks) k.seen = t;
    source.video.play().catch(() => fail('The camera could not continue.'));
  }
}

// ---------- saved videos ----------
// Two copies of the video play. A hidden one, the scout, runs a little ahead and is checked. The one on screen follows,
// so every box can be placed exactly between two checked pictures. What was checked is kept: going back or playing again needs no new checks.
let story = [], from = 0, front = 0, due = [], leap = 0; // every ship followed so far; the checked stretch in seconds; alerts the screen has not reached yet
function rescout(at) {
  leap++; tracker.reset(); story = []; due = []; from = front = at; source.begun = false;
  source.scout.pause(); source.scout.currentTime = at;
}
function recheck() { source?.show ? rescout(source.show.currentTime) : look(); } // after a new model or setting
function jump(to) {
  if (!source?.show) return;
  if (source.over) { source.over = false; $('pause').textContent = 'Continue'; }
  if (to < from - 0.05 || to > front + 0.3) { rescout(to); counted = none(); source.jumped = to > 0; }
  source.show.currentTime = to;
}
$('seek').oninput = () => jump(+$('seek').value);
function follow() { // keeps the screen just behind the scout
  const v = source.show, scout = source.scout, t = v.currentTime, step = source.step || 0.2;
  if (v.ended || (front === Infinity && t >= v.duration - 0.02)) {
    if (!source.over) { hold(); source.over = true; say(source.jumped ? 'Video finished.' : `Video finished. ${tally()}`); $('pause').textContent = 'Play again'; }
    return;
  }
  if (held || v.seeking || t >= front || (v.paused && front - t < Math.min(step, 0.5))) { if (!v.paused) v.pause(); return; }
  const behind = scout.currentTime - 2.3 * step - t; // a result is up to two looks old when the next one arrives
  let want = 1;
  if (front !== Infinity && behind < 1.5) want = Math.max(0.0625, Math.min(1, scout.playbackRate * Math.max(0.6, Math.min(1.4, 1 + behind / (4 * step)))));
  if (Math.abs(want / v.playbackRate - 1) > 0.05) v.playbackRate = want;
  if (v.paused) v.play().catch(() => {});
}
// Where every ship is at one moment of the video: between the checked pictures just before and just after it
function boxesAt(at) {
  const list = [];
  for (const t of story) {
    const p = t.path;
    if (p.length < 2 && !t.level) continue;
    let i = p.length - 1;
    while (i >= 0 && p[i].at > at + 0.001) i--;
    if (i < 0) continue;
    const a = p[i], b = p[i + 1], dt = at - a.at;
    let box = a;
    if (b && b.at - a.at <= 1.5) { const k = dt / (b.at - a.at), mix = (n) => a[n] + (b[n] - a[n]) * k; box = { x: mix('x'), y: mix('y'), w: mix('w'), h: mix('h') }; }
    else if (dt > 0.12) {
      if (b || dt > 1 || !tracker.tracks.includes(t) || !(t.looks.at(-1) || t.looks.at(-2))) continue; // it is gone
      box = { ...a, x: a.x + t.vx * dt, y: a.y + t.vy * dt };
    }
    list.push({ id: t.id, x: box.x, y: box.y, w: box.w, h: box.h, score: a.score, kind: t.level || t.clear ? Tracker.kind(t) : 'Possible' });
  }
  return list;
}

// ---------- watching ----------
const wait = () => new Promise((r) => setTimeout(r, 30));
const BUDGET = 150;  // milliseconds for one look at live video. A fast device fits every window into it, a slow one takes them in turn
const ENOUGH = 3;    // looks for each second of video. A device that cannot reach this plays saved video slower, so nothing is skipped
async function loop(mine) {
  let last = -1, moved = now(), rate = 0, lost = false, slowSince = 0;
  while (mine === run) {
    const v = source.video, e = engine, file = !!source.show;
    if (v.currentTime !== last) { last = v.currentTime; moved = now(); if (lost) { lost = false; videoLost = false; setStatus(); fail(''); } }
    else if (!file && !held && now() - moved > 5) { // no new picture: warn once, then keep trying to reconnect by itself
      if (!lost) { lost = true; videoLost = true; setStatus(); fail('No new picture for 5 seconds. Trying to reconnect.'); if ($('sound').checked) siren(3); }
      if (source.stream && now() - (source.retried || 0) > 5) { source.retried = now(); reconnectCamera(); }
    }
    if (file && v.ended && front > 0) front = Infinity; // all of it has been checked
    if ((held && !file) || lost || !e || v.readyState < 2 || v.seeking || front === Infinity) { if (held) moved = now(); await wait(); continue; }
    if (file && !e.names) await Promise.race([e.naming, new Promise((r) => setTimeout(r, 4000))]); // the screen waits anyway, so let it name ships from the start
    const t0 = now(), here = leap, shot = frameOf(v), at = file ? shot.at : t0, [W, H] = grab(shot.pic, v.videoWidth, v.videoHeight, 1920);
    shot.done();
    if (file && source.begun && at <= front) { await wait(); continue; } // still the same picture
    const stale = () => mine !== run || e !== engine || here !== leap;
    try {
      const seen = await check(e, W, H, { budget: e.device === 'graphics chip' ? 0 : BUDGET });
      if (stale()) continue;
      const w = e.names && e.weights; tracker.rules.weigh = w ? (b, none) => weigh(w, b, none) : null;
      const found = tracker.update(seen.boxes, W, at, { clock: now(), done: seen.done, left: seen.left });
      if (e.names) { // Ship or boat? Three looks for each new one, then a fresh look now and then
        const some = tracker.tracks.filter((t) => t.seen === at && (w || t.level || t.sure.includes(1)) && (t.asked < 3 || t.looks.length >= 10 && (t.skip = (t.skip || 0) + 1) % 15 === 0)).sort((p, q) => p.asked - q.asked || (q.box.raw || 0) - (p.box.raw || 0)).slice(0, w ? 8 : 4);
        const ask = [...new Set([...found.map((a) => a.track).filter((t) => !t.asked), ...some])];
        const votes = ask.length ? await within(LIMIT, e.kind(ask.map((t) => t.box)), 'The ship or boat check took too long.') : [];
        if (stale()) continue;
        ask.forEach((t, i) => tracker.vote(t, ...votes[i]));
      }
      const took = now() - t0; rate = rate ? rate * 0.8 + 0.2 / took : 1 / took;
      if (!file) { // live video: warn if the computer cannot keep up, but keep every check on
        if (e.device === 'graphics chip' && rate < SET.looksPerSecondNeeded) { slowSince = slowSince || now(); if (now() - slowSince > 30) tooSlow = true; } else { slowSince = 0; tooSlow = false; }
        setStatus();
      }
      const speed = file ? pace(v, rate) : 1;
      $('speed').textContent = `${rate.toFixed(1)} looks a second on this device's ${e.device}${speed < 1 ? `. Playing at ${speed.toFixed(2)}x while it checks. Play again runs at full speed` : ''}`;
      if (file) {
        for (const t of tracker.tracks) {
          if (!t.path) { t.path = []; story.push(t); }
          if (t.seen === at && t.looks.at(-1)) { const { x, y, w, h, score } = t.box; t.path.push({ at, x, y, w, h, score }); }
          if (t.sure.at(-1)) t.clear = true;
        }
        for (const a of found) { a.at = at; a.kind = Tracker.kind(a.track); a.photo = snap(a, buffer, W, H); due.push(a); }
        source.size = [W, H]; source.step = speed / rate; front = at;
        if (!source.begun) { source.begun = true; v.play().catch(() => fail('The video could not start.')); }
      } else {
        slow = rate < 1.5;
        if (slow) drawAll(buffer, W, H, shown(at));
        for (const a of found) raise(a, buffer, W, H);
      }
    } catch (err) { if (stale()) continue; fail(err.message); if ($('sound').checked) siren(3); await new Promise((r) => setTimeout(r, 1500)); } // keep going; it restarts itself
    await new Promise((r) => setTimeout(r, 0));
  }
}
function pace(v, rate) { // how fast the scout may run and still be checked often enough
  const want = Math.max(0.0625, Math.min(1, rate / ENOUGH));
  if (want === 1 ? v.playbackRate !== 1 : Math.abs(want / v.playbackRate - 1) > 0.15) v.playbackRate = want;
  return v.playbackRate;
}
const LIMIT = 30; // seconds for one check; a photo gets three times as long
async function check(e, W, H, { budget = 0 } = {}) {
  const w = e.weights, sure = w ? w.clear : SET.fallbackLevel, limit = budget ? LIMIT : 3 * LIMIT;
  try {
    // Always the whole picture and all six zoomed-in windows (far). Never the sideways or tilted look.
    return await within(limit, e.look(await createImageBitmap(buffer), W, H, { sure, faint: w ? w.floor : (SET.faintSec ? sure / 2 : 0), budget, far: true }),
      `The check took over ${limit} seconds, so it was stopped.`);
  } catch (err) { if (e !== engine) throw err; gpuLost(); throw err.late ? err : new Error(`Detection stopped working: ${err.message}`); }
}
const buffer = document.createElement('canvas');
function grab(src, w, h, most) { // bigger pictures are made smaller first: the model cannot use the extra detail
  const k = Math.min(1, most / Math.max(w, h)), W = Math.round(w * k), H = Math.round(h * k);
  if (buffer.width !== W || buffer.height !== H) { buffer.width = W; buffer.height = H; }
  buffer.getContext('2d').drawImage(src, 0, 0, W, H);
  return [W, H];
}
let looking = 0;
async function look() { // one photo: check it thoroughly, straight away
  const pic = source?.still, e = engine;
  if (!e || !pic) return;
  const turn = ++looking, [W, H] = grab(pic, pic.naturalWidth, pic.naturalHeight, 2560), stale = () => e !== engine || turn !== looking || pic !== source?.still;
  say('Checking the photo…'); hideAlert(); waiting = [];
  try {
    let { boxes } = await check(e, W, H);
    if (stale()) return;
    await e.naming;
    const names = e.names && boxes.length ? await e.kind(boxes) : [];
    if (stale()) return;
    boxes.forEach((b, i) => { b.kind = names[i] ? Tracker.name(names[i][0], names[i][1]) : 'Vessel'; });
    if (e.weights && names.length) { boxes.forEach((b, i) => { b.raw = b.score; }); boxes.forEach((b, i) => { b.score = weigh(e.weights, b, names[i][2]); }); boxes = boxes.filter((b) => b.score >= SET.level); }
    drawAll(buffer, W, H, boxes);
    if (!boxes.length) return say('No ship or boat found');
    const big = boxes.reduce((a, b) => (b.w > a.w ? b : a));
    const [level, why] = tracker.grade((100 * big.w) / W, 1);
    counted = none(); raise({ id: 0, level, why, score: big.score, box: big, kind: big.kind, count: boxes.length, all: boxes }, buffer, W, H);
  } catch (err) { if (!stale()) { say('Photo not checked'); fail(err.message); } }
}
// Draws on the page. Boxes are in a W by H picture, whatever size the screen copy has
function drawAll(src, W, H, boxes) {
  const k = Math.min(1, 1600 / W), w = Math.round(W * k), h = Math.round(H * k);
  if (view.width !== w || view.height !== h) { view.width = w; view.height = h; }
  pen.setTransform(w / W, 0, 0, h / H, 0, 0);
  draw(pen, src, W, H, boxes, W / Math.min(960, Math.max(320, view.clientWidth * 1.15)));
}
function draw(pen, src, W, H, boxes, u = W / 960) {
  pen.drawImage(src, 0, 0, W, H);
  pen.font = `700 ${16 * u}px system-ui, sans-serif`; pen.lineWidth = 3 * u;
  const taken = [];
  for (const b of [...boxes].sort((p, q) => q.w - p.w)) {
    pen.setLineDash(b.kind === 'Possible' ? [6 * u, 5 * u] : []);
    pen.strokeStyle = COLOR[b.kind]; pen.strokeRect(b.x, b.y, b.w, b.h);
    const text = `${b.kind} ${pct(b.score)}`, w = pen.measureText(text).width + 10 * u, h = 23 * u;
    const x = Math.max(0, Math.min(W - w, b.x)), y = b.y > h ? b.y - h : b.y + b.h;
    if (taken.some((t) => x < t.x + t.w && t.x < x + w && y < t.y + t.h && t.y < y + h)) continue; // crowded: the box stays, its label waits
    taken.push({ x, y, w, h });
    pen.fillStyle = COLOR[b.kind]; pen.fillRect(x, y, w, h); pen.fillStyle = '#fff'; pen.fillText(text, x + 5 * u, y + 17 * u);
  }
}
// What to show now: everything seen in one of the last two looks, moved on to where it should be by now
function shown(at) {
  return tracker.tracks.filter((t) => (t.level || t.looks.reduce((p, q) => p + q, 0) > 1) && (t.looks.at(-1) || t.looks.at(-2)))
    .map((t) => ({ ...(held ? t.box : tracker.where(t, at)), kind: t.level || t.sure.includes(1) ? Tracker.kind(t) : 'Possible', score: t.box.score }));
}
let slow = false; // a camera checked less than 1.5 times a second: show the checked picture itself, so boxes never trail behind ships
function paint(mine) { // runs with every new picture on the screen
  if (mine !== run || !source?.video) return;
  if (source.show) {
    follow();
    const v = source.show, at = v.currentTime, [W, H] = source.size || [v.videoWidth, v.videoHeight];
    if (v.readyState >= 2) {
      const shot = frameOf(v);
      drawAll(shot.pic, W, H, boxesAt(shot.at));
      shot.done();
    }
    while (due.length && due[0].at <= at) raise(due.shift());
    if (document.activeElement !== $('seek') || !held) $('seek').value = at;
  } else if (source.video.readyState >= 2 && (!slow || held)) {
    const v = source.video, k = Math.min(1, 1920 / Math.max(v.videoWidth, v.videoHeight));
    drawAll(v, Math.round(v.videoWidth * k), Math.round(v.videoHeight * k), shown(now()));
  }
  requestAnimationFrame(() => paint(mine));
}

// ---------- alerts ----------
var counted = none();
function none() { return { Ship: 0, Boat: 0, Vessel: 0 }; }
const tally = () => { const say = Object.entries(counted).filter(([, n]) => n).map(([k, n]) => `${n} ${k.toLowerCase()}${n === 1 ? '' : 's'}`); return say.length ? `Detected ${say.join(', ')}.` : 'Nothing detected.'; };
function snap(a, src, W, H) { // a small picture of the moment, with its boxes
  const thumb = document.createElement('canvas'), k = Math.min(1, 640 / W), tp = thumb.getContext('2d');
  thumb.width = W * k; thumb.height = H * k; tp.scale(k, k);
  draw(tp, src, W, H, a.all || [{ ...a.box, kind: a.kind }]);
  return thumb.toDataURL('image/jpeg', 0.8);
}
function raise(a, src = null, W = 0, H = 0) {
  a.kind ||= Tracker.kind(a.track);
  if (a.track) { a.count = (source?.show ? boxesAt(clock()) : shown(clock())).length; if (!a.track.counted) { a.track.counted = true; counted[a.kind]++; } }
  a.time = new Date(); a.photo ||= src ? snap(a, src, W, H) : view.toDataURL('image/jpeg', 0.8); a.row = addRow(a);
  announce(a.kind, a.level);
  if ($('sound').checked) siren(a.level);
  send(a);
  if (source?.video) return; // live or saved video: keep watching; the capture list holds the record
  waiting = waiting.filter((w) => w.id !== a.id); // a higher level replaces the lower one
  if (open && open.id !== a.id && open.level > a.level) waiting.push(a);
  else { if (open && open.id !== a.id) waiting.push(open); showAlert(a); }
}
function describe(a) {
  const more = a.count > 1 ? ` ${a.count} in view.` : '';
  return `${a.kind}, ${pct(a.score)} sure. Level ${a.level}, ${a.why}.${more}`;
}
function showAlert(a) {
  open = a;
  $('alert').className = `l${a.level}`; $('alert-title').textContent = `${title(a)}, ${pct(a.score)}`; $('alert-text').textContent = describe(a);
  const to = $(`mail${a.level}`).value.split(',').map((s) => encodeURIComponent(s.trim())).join(',');
  $('mail').href = `mailto:${to}?subject=${encodeURIComponent(`${title(a)} (level ${a.level})`)}&body=${encodeURIComponent(`${describe(a)}\nTime: ${a.time.toLocaleString()}\n\nSent from Shipwatch. Please check the video before acting.`)}`;
  $('mail').hidden = canSend; $('alert').hidden = false;
}
function hideAlert() { open = null; $('alert').hidden = true; }
function answer(ship) {
  if (!open) return;
  open.row.textContent = ship ? 'Marked correct' : 'Marked wrong';
  tracker.acknowledge(open.id); hideAlert();
  if (waiting.length) return showAlert(waiting.sort((a, b) => b.level - a.level).shift());
  if (source?.still) say('Photo checked'); else resume();
}
$('yes').onclick = () => answer(true);
$('no').onclick = () => answer(false);
function addRow(a) {
  $('none').hidden = true;
  const li = document.createElement('li'), img = new Image(), box = document.createElement('div'), b = document.createElement('b'), t = document.createElement('span'), s = document.createElement('span');
  img.src = a.photo; img.alt = `${title(a)} at ${a.time.toLocaleTimeString()}`;
  b.textContent = `${title(a)}, ${pct(a.score)}`; t.textContent = `${a.at === undefined ? a.time.toLocaleString() : `At ${stamp(a.at)} in the video`}, level ${a.level}, ${a.why}`; s.textContent = source?.still ? 'Waiting for an answer' : '';
  box.append(b, t, s); li.append(img, box); $('list').prepend(li);
  while ($('list').children.length > 200) $('list').lastChild.remove();
  return s;
}
setInterval(() => { if (source?.video && !source.over) for (const a of tracker.escalate(now())) raise(a); }, 1000);


// ---------- voice: a short chime, then "Ship detected" ----------
// Uses a voice already on this device, so it works offline. If there is none, it plays our own recordings.
const speech = window.speechSynthesis, heard = new Map();
let talking = false;
function announce(kind, level) { // many boats at once become one sentence
  const key = `${kind} ${level}`; heard.set(key, (heard.get(key) || 0) + 1); talk();
}
async function talk() {
  if (talking) return;
  talking = true;
  try {
    await new Promise((r) => setTimeout(r, 250));
    while (heard.size) {
      const key = [...heard.keys()].sort((a, b) => b.at(-1) - a.at(-1))[0], many = heard.get(key) > 1, [kind, level] = key.split(' ');
      heard.delete(key); chime();
      await new Promise((r) => setTimeout(r, 420));
      const text = { 1: `${kind}${many ? 's' : ''} detected`, 2: `${kind} coming close`, 3: `Warning. ${kind} very close` }[level];
      const part = { 1: many ? 'many' : 'detected', 2: 'close', 3: 'urgent' }[level];
      window.lastSaid = text;
      await within(6, speak(text, `voice/${kind.toLowerCase()}-${part}.wav`), 'voice').catch(() => {});
      await new Promise((r) => setTimeout(r, 300));
    }
  } finally { talking = false; }
}
function speak(text, file) {
  const mine = speech?.getVoices().filter((v) => v.localService && v.lang.startsWith('en')) || [];
  const voice = mine.find((v) => v.lang.replace('_', '-') === 'en-IN') || mine.find((v) => v.default) || mine[0];
  const recording = () => new Promise((done) => { const a = new Audio(new URL(file, import.meta.url)); a.onended = a.onerror = done; a.play().catch(done); });
  if (!voice) return recording();
  return new Promise((done) => {
    const u = new SpeechSynthesisUtterance(text); u.voice = voice; u.lang = voice.lang; u.rate = 0.95;
    u.onend = done; u.onerror = () => recording().then(done); speech.cancel(); speech.speak(u);
  });
}
speech?.getVoices();
function chime() {
  if (!audio) return;
  [[880, 0], [1320, 0.16]].forEach(([f, at]) => {
    const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime + at;
    o.frequency.value = f; g.gain.setValueAtTime(0.25, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.3); o.connect(g).connect(audio.destination); o.start(t); o.stop(t + 0.3);
  });
}
$('try').onclick = () => { wakeAudio(); announce('Ship', 1); announce('Boat', 1); };

// ---------- siren ----------
function wakeAudio() { try { audio ||= new AudioContext(); audio.resume(); } catch {} }
function siren(level) {
  if (!audio) return;
  for (let i = 0; i < level * 2; i++) {
    const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime + i * 0.28;
    o.type = 'square'; o.frequency.value = i % 2 ? 660 : 880; g.gain.value = 0.12; o.connect(g).connect(audio.destination); o.start(t); o.stop(t + 0.24);
  }
}

// ---------- email: sent by the ground computer if it is set up, otherwise drafted ----------
async function send(a) {
  if (!canSend) return;
  try {
    const r = await fetch('api/alert', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Shipwatch': '1' }, body: JSON.stringify({ level: a.level, text: describe(a), time: a.time.toISOString(), photo: a.photo }) });
    if (!r.ok) throw 0;
  } catch { fail('The email could not be sent. Tell the next person by phone.'); }
}
fetch('api/status').then((r) => (r.ok ? r.json() : {})).then((s) => { canSend = !!s.email; }).catch(() => {}).finally(() => {
  $('mail-note').textContent = canSend ? 'Emails go out by themselves to the lists in email.json on this computer.' : 'Write email opens a ready draft in your mail app. Automatic sending needs email.json set up on the computer that runs Shipwatch.';
});
window.shipwatch = { boxesAt, frameOf, get source() { return source; }, get story() { return story; }, get settings() { return SET; }, get device() { return engine?.device; } }; // lets the tests read what is drawn
boot();
