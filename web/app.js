import { ShipDetector, MODELS, sizeOf, within } from './detector.js';
import { Tracker } from './tracker.js';

const $ = (id) => document.getElementById(id);
const view = $('view'), pen = view.getContext('2d');
const title = (a) => ({ 1: `${a.kind} detected`, 2: `${a.kind} close`, 3: `Urgent: ${a.kind.toLowerCase()}` })[a.level];
const COLOR = { Ship: '#e0218a', Boat: '#0b7fd1', Vessel: '#7a5cc8', Possible: '#5f6b76' };
const pct = (s) => `${Math.round(s * 100)}%`;
const now = () => performance.now() / 1000;

let detector, source, run = 0, held = false, open = null, waiting = [], canSend = false, audio;
const tracker = new Tracker();

// ---------- settings, remembered on this device ----------
const FIELDS = ['min', 'confirmSec', 'ackSec', 'nearPct', 'veryNearPct', 'hold', 'far', 'turned', 'tilted', 'faint', 'voice', 'sound', 'model', 'mail1', 'mail2', 'mail3'];
let saved = {};
try { saved = JSON.parse(localStorage.getItem('shipwatch2') || '{}'); } catch {}
const picked = !!saved.model; // the person chose a model themselves
if (!MODELS[saved.model]) saved.model = /Android|iPhone|iPad/i.test(navigator.userAgent) ? 'tiny' : navigator.gpu ? 'medium' : 'small';
if (!('far' in saved)) saved.far = saved.model === 'medium';
for (const f of FIELDS) {
  const e = $(f), key = e.type === 'checkbox' ? 'checked' : 'value';
  if (f in saved) e[key] = saved[f];
  e.addEventListener('input', () => {
    saved[f] = e[key];
    try { localStorage.setItem('shipwatch2', JSON.stringify(saved)); } catch {}
    apply();
    if (f === 'model') { changed = true; loadModel(); }
    if (source?.still && ['min', 'far', 'turned', 'tilted', 'nearPct', 'veryNearPct'].includes(f)) look();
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
let loading = 0, changed = false;
async function loadModel(processorOnly = false) {
  const mine = ++loading, name = $('model').value, total = sizeOf(name);
  detector = null; say('Loading the ship model…'); $('bar').hidden = false;
  try {
    const d = await ShipDetector.load(name, (n) => { if (mine === loading) $('bar').value = Math.min(1, n / total); }, processorOnly);
    if (mine !== loading) return;
    if (d.device === 'processor' && !picked && name === 'medium' && !changed) { // no graphics chip: the big model would crawl
      $('model').value = 'small'; $('far').checked = false; return loadModel(processorOnly);
    }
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
  source = null; held = false; slow = false; waiting = []; heard.clear(); speech?.cancel(); counted = none(); tracker.reset(); hideAlert();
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
    if (!s.still) paint(mine);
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
$('pause').onclick = () => { source?.video?.ended ? again() : held ? resume() : (hold(), say('Paused')); };
function hold() { held = true; source?.video?.pause(); $('pause').textContent = 'Continue'; }
function again() { // play the same video from the start
  tracker.reset(); heard.clear(); counted = none(); held = false; $('pause').textContent = 'Pause'; say('Watching');
  source.video.currentTime = 0; source.video.play(); loop(run);
}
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
    if (v.ended) { say(`Video finished. ${tally()}`); $('pause').textContent = 'Play again'; return; }
    if (v.currentTime !== last) { last = v.currentTime; moved = now(); if (lost) { lost = false; say('Watching'); fail(''); } }
    else if (!held && !lost && now() - moved > 5) { lost = true; say('Video lost'); fail('No new picture for 5 seconds. Check the camera. Ships cannot be seen until it returns.'); if ($('sound').checked) siren(3); }
    if (held || lost || !detector || v.readyState < 2) { if (held) moved = now(); await wait(); continue; }
    const t0 = now(), W = v.videoWidth, H = v.videoHeight, frame = grab(v, W, H);
    try {
      const boxes = await check(frame, W, H, $('tilted').checked, $('faint').checked);
      if (mine !== run) return;
      const found = tracker.update(boxes, W, t0);
      // Decide ship or boat: three looks for each new one, then a fresh look now and then
      const ask = tracker.tracks.filter((t) => t.seen === t0 && (t.level || t.sure.includes(1)) && (t.asked < 3 || t.looks.length >= 10 && (t.skip = (t.skip || 0) + 1) % 15 === 0)).sort((p, q) => p.asked - q.asked).slice(0, 4);
      for (const t of ask) { tracker.vote(t, ...await within(LIMIT, detector.kind(frame, t.box), 'The ship or boat check took too long.')); }
      if (mine !== run) return;
      for (const a of found) if (!a.track.asked) tracker.vote(a.track, ...await detector.kind(frame, a.track.box));
      if (mine !== run) return;
      rate = rate ? rate * 0.8 + 0.2 / (now() - t0) : 1 / (now() - t0);
      slow = rate < 2;
      if (slow) { size(W, H); draw(pen, frame, W, H, shown(t0)); }
      $('speed').textContent = `${rate.toFixed(1)} looks a second on this device's ${detector.device}`;
      for (const a of found) raise(a, frame, W, H);
    } catch (e) { if (mine !== run) return; fail(e.message); say('Not watching'); if ($('sound').checked) siren(3); source.video.pause(); $('pause').disabled = true; return; }
    await new Promise((r) => setTimeout(r, 0));
  }
}
const LIMIT = 30; // seconds for one check
async function check(frame, W, H, tilted, faint) { // faint: also keep an eye on anything half as sure
  try {
    return await within(LIMIT, detector.detect(frame, W, H, $('min').value / 100, { far: $('far').checked, turned: $('turned').checked, tilted, faint: faint ? $('min').value / 200 : 0 }),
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
    for (const b of boxes) { const [ship, boat] = await detector.kind(frame, b); b.kind = Tracker.name(ship, boat); }
    if (mine !== run || turn !== looking) return;
    size(W, H); draw(pen, frame, W, H, boxes);
    if (!boxes.length) return say('No ship or boat found');
    const big = boxes.reduce((a, b) => (b.w > a.w ? b : a));
    const [level, why] = tracker.grade((100 * big.w) / W, 1);
    counted = none(); raise({ id: 0, level, why, score: big.score, box: big, kind: big.kind, count: boxes.length, all: boxes }, frame, W, H);
  } catch (e) { if (mine === run) { say('Photo not checked'); fail(e.message); } }
}
function size(W, H) { if (view.width !== W || view.height !== H) { view.width = W; view.height = H; } }
function draw(pen, src, W, H, boxes) {
  pen.drawImage(src, 0, 0, W, H);
  const u = W / 960; pen.font = `700 ${16 * u}px system-ui, sans-serif`; pen.lineWidth = 3 * u;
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
let slow = false; // under 2 looks a second: show the checked frame itself, so boxes never trail behind ships
function paint(mine) { // the picture runs smoothly even when each look is slow
  if (mine !== run || !source?.video) return;
  const v = source.video;
  if (v.readyState >= 2 && !slow) { size(v.videoWidth, v.videoHeight); draw(pen, v, view.width, view.height, shown(now())); }
  requestAnimationFrame(() => paint(mine));
}

// ---------- alerts ----------
var counted = none();
function none() { return { Ship: 0, Boat: 0, Vessel: 0 }; }
const tally = () => { const say = Object.entries(counted).filter(([, n]) => n).map(([k, n]) => `${n} ${k.toLowerCase()}${n === 1 ? '' : 's'}`); return say.length ? `Detected ${say.join(', ')}.` : 'Nothing detected.'; };
function raise(a, src = view, W = view.width, H = view.height) {
  a.kind ||= Tracker.kind(a.track);
  if (a.track) { a.count = shown(now()).length; if (!a.track.counted) { a.track.counted = true; counted[a.kind]++; } }
  const thumb = document.createElement('canvas'), k = Math.min(1, 640 / W);
  thumb.width = W * k; thumb.height = H * k;
  const tp = thumb.getContext('2d'); tp.scale(k, k);
  if (src === view) tp.drawImage(view, 0, 0); else draw(tp, src, W, H, a.all || [{ ...a.box, kind: a.kind }]);
  a.time = new Date(); a.photo = thumb.toDataURL('image/jpeg', 0.8); a.row = addRow(a);
  if ($('voice').checked) announce(a.kind, a.level);
  if ($('sound').checked) siren(a.level);
  send(a);
  if (source?.video && !$('hold').checked) { say(title(a)); return; } // keep watching; the list below holds the record
  waiting = waiting.filter((w) => w.id !== a.id); // a higher level replaces the lower one
  if (open && open.id !== a.id && open.level > a.level) waiting.push(a);
  else { if (open && open.id !== a.id) waiting.push(open); showAlert(a); }
  if ($('hold').checked && source?.video) hold();
}
function describe(a) {
  const more = a.count > 1 ? ` ${a.count} in view.` : '';
  return `${a.kind}, ${pct(a.score)} sure. Level ${a.level}, ${a.why}.${more}`;
}
function showAlert(a) {
  open = a; say(title(a));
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
  b.textContent = `${title(a)}, ${pct(a.score)}`; t.textContent = `${a.time.toLocaleString()}, level ${a.level}, ${a.why}`; s.textContent = source?.still || $('hold').checked ? 'Waiting for an answer' : '';
  box.append(b, t, s); li.append(img, box); $('list').prepend(li);
  while ($('list').children.length > 200) $('list').lastChild.remove();
  return s;
}
setInterval(() => { if (source?.video) for (const a of tracker.escalate(now())) raise(a); }, 1000);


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
loadModel();
