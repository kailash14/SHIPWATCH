import { ShipDetector, MODELS, within } from './detector.js';
import { Tracker } from './tracker.js';

const $ = (id) => document.getElementById(id);
const view = $('view'), pen = view.getContext('2d');
const LEVEL = { 1: 'Ship found', 2: 'Ship close', 3: 'Urgent: ship' };
const pct = (s) => `${Math.round(s * 100)}%`;
const now = () => performance.now() / 1000;

let detector, source, run = 0, held = false, open = null, waiting = [], canSend = false, audio;
const tracker = new Tracker();

// ---------- settings, remembered on this device ----------
const FIELDS = ['min', 'confirmSec', 'ackSec', 'nearPct', 'veryNearPct', 'hold', 'far', 'tilted', 'sound', 'model', 'mail1', 'mail2', 'mail3'];
let saved = {};
try { saved = JSON.parse(localStorage.getItem('shipwatch') || '{}'); } catch {}
if (!MODELS[saved.model]) saved.model = /Android|iPhone|iPad/i.test(navigator.userAgent) ? 'tiny' : navigator.gpu && location.hostname === 'localhost' ? 'medium' : 'small';
for (const f of FIELDS) {
  const e = $(f), key = e.type === 'checkbox' ? 'checked' : 'value';
  if (f in saved) e[key] = saved[f];
  e.addEventListener('input', () => {
    saved[f] = e[key];
    try { localStorage.setItem('shipwatch', JSON.stringify(saved)); } catch {}
    apply();
    if (f === 'model') loadModel();
    if (source?.still && ['min', 'far', 'tilted', 'nearPct', 'veryNearPct'].includes(f)) look();
  });
}
function apply() {
  $('min-out').value = `${$('min').value}%`;
  for (const f of ['confirmSec', 'ackSec', 'nearPct', 'veryNearPct']) {
    const v = parseFloat($(f).value);
    if (v >= 0) tracker.rules[f] = v;
  }
}
apply();

// ---------- model ----------
let loading = 0;
async function loadModel(processorOnly = false) {
  const mine = ++loading, name = $('model').value, total = MODELS[name].bytes;
  detector = null; say('Loading the ship model…'); $('bar').hidden = false;
  try {
    const d = await ShipDetector.load(name, (n) => { if (mine === loading) $('bar').value = Math.min(1, n / total); }, processorOnly);
    if (mine !== loading) return;
    detector = d; $('bar').hidden = true;
    if (!source || source.still || !$('pause').disabled) say(source ? 'Watching' : 'Ready'); $('speed').textContent = `Runs on this device's ${d.device}`;
    if (source?.still) look();
  } catch (e) { if (mine === loading) { say('Model did not load'); fail(`The ship model could not start. ${e.message}`); } }
}
const say = (t) => { $('state').textContent = t; };
const fail = (t) => { $('error').textContent = t; $('error').hidden = !t; };

// ---------- sources ----------
function stop() {
  run++;
  if (source?.stream) source.stream.getTracks().forEach((t) => t.stop());
  if (source?.url) URL.revokeObjectURL(source.url);
  if (source?.video) { source.video.pause(); source.video.srcObject = null; source.video.removeAttribute('src'); }
  source = null; held = false; waiting = []; tracker.reset(); hideAlert();
  $('pause').disabled = $('stop').disabled = true; $('pause').textContent = 'Pause'; $('empty').hidden = false;
  if (detector) say('Ready');
}
async function start(make) {
  stop(); fail(''); wakeAudio();
  const mine = run;
  try {
    const s = await make();
    if (mine !== run) { s.stream?.getTracks().forEach((t) => t.stop()); return; }
    source = s; $('empty').hidden = true; $('stop').disabled = false; $('pause').disabled = !!s.still;
    if (detector) say('Watching');
    s.still ? look() : loop(mine);
  } catch (e) {
    if (mine !== run) return;
    fail(e.name === 'NotAllowedError' ? 'The camera is blocked. Allow camera access for this page, or open a photo or video instead.'
      : e.name === 'NotFoundError' ? 'No camera was found. Open a photo or video instead.' : e.message);
  }
}
function newVideo() { return Object.assign(document.createElement('video'), { muted: true, playsInline: true }); }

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
function openFile(file) {
  start(async () => {
    const url = URL.createObjectURL(file);
    const bad = new Error('This file could not be opened. Use a JPG or PNG photo, or an MP4 video.');
    if (file.type.startsWith('video/')) {
      const video = newVideo(); video.src = url;
      try { await video.play(); } catch { URL.revokeObjectURL(url); throw bad; }
      return { video, url };
    }
    const still = new Image(); still.src = url;
    try { await still.decode(); } catch { URL.revokeObjectURL(url); throw bad; }
    return { still, url };
  });
}
$('stage').ondragover = (e) => e.preventDefault();
$('stage').ondrop = (e) => { e.preventDefault(); if (e.dataTransfer.files[0]) openFile(e.dataTransfer.files[0]); };
$('stop').onclick = stop;
$('pause').onclick = () => { held ? resume() : (hold(), say('Paused')); };
function hold() { held = true; source?.video?.pause(); $('pause').textContent = 'Continue'; }
function resume() {
  if (!source?.video || !held) return;
  held = false; $('pause').textContent = 'Pause'; say('Watching');
  // Time spent stopped must not make a tracked ship look lost.
  const t = now(); for (const k of tracker.tracks) k.seen = t;
  if (!source.video.ended) source.video.play().catch(() => fail('The video could not continue.'));
}

// ---------- watching ----------
const wait = () => new Promise((r) => setTimeout(r, 30));
async function loop(mine) {
  let last = -1, moved = now(), rate = 0, lost = false;
  while (mine === run) {
    const v = source.video;
    if (v.ended) { say('Video finished'); $('pause').disabled = true; return; }
    if (v.currentTime !== last) { last = v.currentTime; moved = now(); if (lost) { lost = false; say('Watching'); fail(''); } }
    else if (!held && !lost && now() - moved > 5) { lost = true; say('Video lost'); fail('No new picture for 5 seconds. Check the camera. Ships cannot be seen until it returns.'); if ($('sound').checked) siren(3); }
    if (held || lost || !detector || v.readyState < 2) { if (held) moved = now(); await wait(); continue; }
    const t0 = now(), W = v.videoWidth, H = v.videoHeight, frame = grab(v, W, H);
    try {
      const boxes = await check(frame, W, H, $('tilted').checked);
      if (mine !== run) return;
      draw(frame, W, H, boxes);
      const found = tracker.update(boxes, W, now());
      rate = rate ? rate * 0.8 + 0.2 / (now() - t0) : 1 / (now() - t0);
      $('speed').textContent = `${rate.toFixed(1)} looks a second on this device's ${detector.device}`;
      for (const a of found) raise(a);
    } catch (e) { if (mine !== run) return; fail(e.message); say('Not watching'); if ($('sound').checked) siren(3); source.video.pause(); $('pause').disabled = true; return; }
    await new Promise((r) => setTimeout(r, 0));
  }
}
const LIMIT = 30; // seconds for one check
async function check(frame, W, H, tilted) {
  try {
    return await within(LIMIT, detector.detect(frame, W, H, $('min').value / 100, { far: $('far').checked, tilted }),
      `The check took over ${LIMIT} seconds, so it was stopped. Choose the Fast model, then open the photo or video again.`);
  } catch (e) { loadModel(true); throw e.late ? e : new Error(`Detection stopped working: ${e.message}. Open the photo or video again.`); }
}
const buffer = document.createElement('canvas');
function grab(src, W, H) {
  if (buffer.width !== W || buffer.height !== H) { buffer.width = W; buffer.height = H; }
  buffer.getContext('2d').drawImage(src, 0, 0, W, H);
  return buffer;
}
let looking = 0;
async function look() { // one photo: judge it straight away
  if (!detector || !source?.still) return;
  const mine = run, turn = ++looking, img = source.still, k = Math.min(1, 2560 / Math.max(img.naturalWidth, img.naturalHeight));
  const W = Math.round(img.naturalWidth * k), H = Math.round(img.naturalHeight * k), frame = grab(img, W, H);
  say('Checking the photo…'); hideAlert(); waiting = [];
  try {
    const boxes = await check(frame, W, H, true);
    if (mine !== run || turn !== looking) return;
    draw(frame, W, H, boxes);
    if (!boxes.length) return say('No ship found');
    const big = boxes.reduce((a, b) => (b.w > a.w ? b : a));
    const [level, why] = tracker.grade((100 * big.w) / W, 1);
    raise({ id: 0, level, why, score: boxes[0].score, box: big, count: boxes.length });
  } catch (e) { if (mine === run) { say('Photo not checked'); fail(e.message); } }
}
function draw(src, W, H, boxes) {
  if (view.width !== W || view.height !== H) { view.width = W; view.height = H; }
  pen.drawImage(src, 0, 0);
  const u = W / 960; pen.font = `700 ${18 * u}px system-ui, sans-serif`; pen.lineWidth = 3 * u;
  for (const b of boxes) {
    const text = `Ship ${pct(b.score)}`, tw = pen.measureText(text).width + 12 * u, ty = b.y > 26 * u ? b.y - 26 * u : b.y;
    pen.strokeStyle = pen.fillStyle = '#e0218a'; pen.strokeRect(b.x, b.y, b.w, b.h); pen.fillRect(b.x, ty, tw, 26 * u);
    pen.fillStyle = '#fff'; pen.fillText(text, b.x + 6 * u, ty + 19 * u);
  }
}

// ---------- alerts ----------
function raise(a) {
  const thumb = document.createElement('canvas'), k = Math.min(1, 640 / view.width);
  thumb.width = view.width * k; thumb.height = view.height * k;
  thumb.getContext('2d').drawImage(view, 0, 0, thumb.width, thumb.height);
  a.time = new Date(); a.photo = thumb.toDataURL('image/jpeg', 0.8); a.row = addRow(a);
  if ($('sound').checked) siren(a.level);
  send(a);
  waiting = waiting.filter((w) => w.id !== a.id); // a higher level replaces the lower one
  if (open && open.id !== a.id && open.level > a.level) waiting.push(a);
  else { if (open && open.id !== a.id) waiting.push(open); showAlert(a); }
  if ($('hold').checked && source?.video) hold();
}
function describe(a) {
  const more = a.count > 1 ? ` ${a.count} ships in view.` : '';
  return `${pct(a.score)} sure it is a ship. Level ${a.level}, ${a.why}.${more}`;
}
function showAlert(a) {
  open = a; say(LEVEL[a.level]);
  $('alert').className = `l${a.level}`; $('alert-title').textContent = `${LEVEL[a.level]}, ${pct(a.score)}`; $('alert-text').textContent = describe(a);
  const to = $(`mail${a.level}`).value.split(',').map((s) => encodeURIComponent(s.trim())).join(',');
  $('mail').href = `mailto:${to}?subject=${encodeURIComponent(`${LEVEL[a.level]} (level ${a.level})`)}&body=${encodeURIComponent(`${describe(a)}\nTime: ${a.time.toLocaleString()}\n\nSent from Shipwatch. Please check the video before acting.`)}`;
  $('mail').hidden = canSend; $('alert').hidden = false;
}
function hideAlert() { open = null; $('alert').hidden = true; }
function answer(ship) {
  if (!open) return;
  open.row.textContent = ship ? 'Confirmed as a ship' : 'Marked as not a ship';
  tracker.acknowledge(open.id); hideAlert();
  if (waiting.length) return showAlert(waiting.sort((a, b) => b.level - a.level).shift());
  if (source?.still) say('Photo checked'); else resume();
}
$('yes').onclick = () => answer(true);
$('no').onclick = () => answer(false);
function addRow(a) {
  $('none').hidden = true;
  const li = document.createElement('li'), img = new Image(), box = document.createElement('div'), b = document.createElement('b'), t = document.createElement('span'), s = document.createElement('span');
  img.src = a.photo; img.alt = `${LEVEL[a.level]} at ${a.time.toLocaleTimeString()}`;
  b.textContent = `${LEVEL[a.level]}, ${pct(a.score)}`; t.textContent = `${a.time.toLocaleString()}, level ${a.level}, ${a.why}`; s.textContent = 'Waiting for an answer';
  box.append(b, t, s); li.append(img, box); $('list').prepend(li);
  while ($('list').children.length > 200) $('list').lastChild.remove();
  return s;
}
setInterval(() => { if (source?.video) for (const a of tracker.escalate(now())) raise(a); }, 1000);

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
loadModel();
