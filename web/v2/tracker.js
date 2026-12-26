// Alert rules. No drawing, no model: numbers in, alerts out, so it can be tested alone.
export const DEFAULTS = {
  confirmSec: 1,     // a ship must be seen for this long before anyone is told
  faintSec: 4,       // a faint one, too weak to trust at once, must keep showing up for this long; 0 is off
  nearPct: 25,       // level 2: ship fills this % of the picture width
  veryNearPct: 50,   // level 3
  growth: 1.4,       // level 2: ship looks this many times wider than when first confirmed
  ackSec: 120,       // level 3: nobody answered within this time, 0 is off
  lostSec: 3,        // stop following a ship not seen for this long
  weigh: null,       // (box, none) => score: weighs in the second look. Then nothing is announced before that look
  min: 0.3,          // the score needed, when weighing
  rememberSec: 10,   // but if it shows up again in the same place within this time, it is not news
};

const overlap = (a, b) => {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / (a.w * a.h + b.w * b.h - w * h);
};
const inside = (a, b) => { // how much of the smaller box lies in the other
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w <= 0 || h <= 0 ? 0 : (w * h) / Math.min(a.w * a.h, b.w * b.h);
};
const gap = (a, b) =>
  Math.hypot(a.x + a.w / 2 - b.x - b.w / 2, a.y + a.h / 2 - b.y - b.h / 2) / Math.max(a.w, b.w);
// Live video is checked a few windows at a time. A ship that sits in a window left for later was not missed, just not looked at yet.
const fits = (b, p) => b.x >= p.x && b.y >= p.y && b.x + b.w <= p.x + p.w && b.y + b.h <= p.y + p.h;
export const wasLookedAt = (b, done = [], left = []) => done.some((p) => fits(b, p)) || !left.some((p) => fits(b, p));
// When the camera turns, everything in view shifts together. Finds that shift: the move under which the most ships
// land on a box of about their own size. No shift wins unless another explains at least two ships more clearly
export function cameraShift(tracks, boxes, reach) {
  const none = { x: 0, y: 0 };
  if (tracks.length < 2 || boxes.length < 2 || tracks.length * boxes.length > 900) return none;
  const mid = (b) => [b.x + b.w / 2, b.y + b.h / 2], alike = (a, b) => Math.max(a.w / b.w, b.w / a.w, a.h / b.h, b.h / a.h) < 1.7;
  const score = (dx, dy) => { // each box may be claimed once
    const free = new Set(boxes); let sum = 0, n = 0;
    for (const a of tracks) {
      let best = 0, pick;
      for (const b of free) {
        if (!alike(a, b)) continue;
        const [ax, ay] = mid(a), [bx, by] = mid(b), s = 1 - Math.hypot(ax + dx - bx, ay + dy - by) / Math.max(a.w, a.h);
        if (s > best) { best = s; pick = b; }
      }
      if (pick) { free.delete(pick); sum += best; n++; }
    }
    return [sum, n];
  };
  let win = none, top = score(0, 0)[0] + 0.5;
  for (const a of tracks) for (const b of boxes) {
    if (!alike(a, b)) continue;
    const [ax, ay] = mid(a), [bx, by] = mid(b), x = bx - ax, y = by - ay;
    if (Math.hypot(x, y) > reach) continue;
    const [sum, n] = score(x, y);
    if (n >= 2 && sum > top) { top = sum; win = { x, y }; }
  }
  return win;
}
const median = (v) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)];

export class Tracker {
  constructor(rules = {}) { this.rules = { ...DEFAULTS, ...rules }; this.reset(); }
  reset() { this.tracks = []; this.past = []; this.next = 1; }

  // boxes: [{x,y,w,h,score}], frameWidth in the same units, now in seconds of video
  // clock: real seconds, for ignored alerts. done, left: windows checked in this look, and those left for later
  update(boxes, frameWidth, now, { clock = now, done, left } = {}) {
    for (const t of this.tracks) t.guess = this.where(t, now); // the drone and the ships both move between looks
    const swing = cameraShift(this.tracks.filter((t) => now - t.seen < 2).map((t) => t.guess), boxes, frameWidth * 0.25);
    for (const t of this.tracks) { t.guess.x += swing.x; t.guess.y += swing.y; }
    const r = this.rules, alerts = [], free = new Set(boxes);
    const pairs = [];
    for (const t of this.tracks) for (const b of boxes) {
      const o = overlap(t.guess, b), g = gap(t.guess, b);
      if (o > 0.15 || g < 1.2) pairs.push([o - g * 0.1, t, b]);
    }
    const used = new Set();
    for (const [, t, b] of pairs.sort((p, q) => q[0] - p[0])) {
      if (used.has(t) || !free.has(b)) continue;
      used.add(t); free.delete(b);
      const dt = now - t.seen;
      if (dt > 0 && dt < 2) {
        const k = t.looks.length > 1 ? 0.6 : 1, m = (a, c) => a + k * (c / dt - a);
        t.vx = m(t.vx, b.x + b.w / 2 - t.box.x - t.box.w / 2); t.vy = m(t.vy, b.y + b.h / 2 - t.box.y - t.box.h / 2);
      }
      b.track = t; t.box = b; t.seen = now; this.judge(t, b); t.widths.push(b.w);
      if (b.score > t.best) t.best = b.score;
    }
    for (const t of this.tracks) if (!used.has(t) && wasLookedAt(t.guess, done, left)) { t.looks.push(0); t.sure.push(0); }
    for (const b of free) {
      const t = b.track = { id: this.next++, vx: 0, vy: 0, ship: 0, boat: 0, none: 0, asked: 0, box: b, first: now, seen: now,
        looks: [], sure: [], widths: [b.w], level: 0, base: 0, told: 0, acked: false };
      this.judge(t, b); t.best = b.score; this.tracks.push(t);
    }
    const here = (t) => now - t.seen <= r.lostSec || t.looks.at(-1) || t.looks.at(-2); // slow devices look less than once a second
    this.past = this.past.concat(this.tracks.filter((t) => t.level && !here(t))).filter((t) => now - t.seen <= r.rememberSec);
    this.tracks = this.tracks.filter(here);

    for (const t of this.tracks) {
      t.looks = t.looks.slice(-10); t.sure = t.sure.slice(-10); t.widths = t.widths.slice(-5);
      if (t.seen !== now) continue;
      const share = (v) => v.reduce((a, b) => a + b, 0) / v.length;
      const wide = median(t.widths), pct = (100 * wide) / frameWidth;
      if (!t.level) {
        const clear = now - t.first >= r.confirmSec && t.looks.length >= 3 && share(t.sure) >= 0.6;
        const steady = r.faintSec && now - t.first >= r.faintSec && t.looks.length >= 4 && share(t.looks) >= 0.7;
        if ((!clear && !steady) || (r.weigh && (!t.asked || !t.looks.at(-1)))) continue;
        const known = this.known(t, now);
        if (known) { // the same ship under a new box: carry on quietly
          t.level = known.level; t.base = known.base; t.told = known.told; t.acked = known.acked; t.counted = known.counted;
          if (known.seen !== now) { this.past = this.past.filter((k) => k !== known); this.tracks = this.tracks.filter((k) => k !== known); }
          continue;
        }
        t.base = wide;
        const [level, why] = this.grade(pct, 1);
        this.raise(t, level, why, clock, alerts);
      } else {
        const [level, why] = this.grade(pct, wide / t.base);
        if (level > t.level && t.looks.at(-1)) this.raise(t, level, why, clock, alerts);
      }
    }
    return alerts;
  }

  // Does this look count as seeing a vessel, and as a clear one?
  judge(t, b) {
    const r = this.rules;
    if (!r.weigh) { t.looks.push(1); t.sure.push(b.faint ? 0 : 1); return; }
    b.raw ??= b.score; b.score = r.weigh(b, t.asked ? t.none / t.asked : undefined);
    t.looks.push(b.score >= r.min / 2 ? 1 : 0); t.sure.push(b.score >= r.min ? 1 : 0);
  }
  // Is this new box a ship that was announced already? Either it was lost a moment ago at this spot,
  // or this box is just a part of it (or the whole of what was only a part).
  known(t, now) {
    return this.tracks.filter((k) => k !== t && k.level).concat(this.past).find((k) =>
      inside(k.box, t.box) > 0.7 || (k.seen !== now && overlap(k.box, t.box) > 0.2));
  }
  // Where a ship should be a moment after it was last seen
  where(t, now) {
    const dt = Math.max(0, Math.min(1, now - t.seen));
    return { ...t.box, track: undefined, x: t.box.x + t.vx * dt, y: t.box.y + t.vy * dt };
  }
  // Every look adds a vote, so one odd frame cannot turn a boat into a ship
  vote(t, ship, boat, none = 0) { t.ship += ship; t.boat += boat; t.none += none; t.asked++; }
  // Say "Ship" or "Boat" only on clear proof. A far-off or half-seen one is a "Vessel".
  static kind(t) { return Tracker.name(t.ship, t.boat, t.asked); }
  static name(ship, boat, looks = 1) {
    if (ship > 3 * boat && ship > 0.25 * looks) return 'Ship';
    return boat > 1.5 * ship && boat > 0.1 * looks ? 'Boat' : 'Vessel';
  }

  // Call on a timer with real seconds, even while the video is paused, so an ignored alert still escalates.
  escalate(now) {
    const alerts = [];
    if (!this.rules.ackSec) return alerts;
    for (const t of this.tracks)
      if (t.level && t.level < 3 && !t.acked && now - t.told >= this.rules.ackSec)
        this.raise(t, 3, 'nobody responded', now, alerts, true);
    return alerts;
  }

  acknowledge(id) { const t = this.tracks.find((t) => t.id === id); if (t) t.acked = true; }

  grade(pct, grew) {
    const r = this.rules;
    if (pct >= r.veryNearPct) return [3, 'very close'];
    if (pct >= r.nearPct) return [2, 'close'];
    if (grew >= r.growth) return [2, 'coming closer'];
    return [1, 'just seen'];
  }
  raise(t, level, why, now, alerts) {
    if (!t.level) t.told = now;
    if (level > t.level) t.acked = false;
    t.level = level;
    alerts.push({ id: t.id, level, why, score: t.box.score, box: t.box, track: t });
  }
}
