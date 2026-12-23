// Alert rules. No drawing, no model: numbers in, alerts out, so it can be tested alone.
export const DEFAULTS = {
  confirmSec: 1,     // a ship must be seen for this long before anyone is told
  nearPct: 25,       // level 2: ship fills this % of the picture width
  veryNearPct: 50,   // level 3
  growth: 1.4,       // level 2: ship looks this many times wider than when first confirmed
  ackSec: 120,       // level 3: nobody answered within this time, 0 is off
  lostSec: 3,        // forget a ship not seen for this long
};

const overlap = (a, b) => {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / (a.w * a.h + b.w * b.h - w * h);
};
const gap = (a, b) =>
  Math.hypot(a.x + a.w / 2 - b.x - b.w / 2, a.y + a.h / 2 - b.y - b.h / 2) / Math.max(a.w, b.w);
const median = (v) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)];

export class Tracker {
  constructor(rules = {}) { this.rules = { ...DEFAULTS, ...rules }; this.reset(); }
  reset() { this.tracks = []; this.next = 1; }

  // boxes: [{x,y,w,h,score}], frameWidth in the same units, now in seconds
  update(boxes, frameWidth, now) {
    for (const t of this.tracks) t.guess = this.where(t, now); // the drone and the ships both move between looks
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
      b.track = t; t.box = b; t.seen = now; t.looks.push(1); t.widths.push(b.w);
      if (b.score > t.best) t.best = b.score;
    }
    for (const t of this.tracks) if (!used.has(t)) t.looks.push(0);
    for (const b of free)
      this.tracks.push(b.track = { id: this.next++, vx: 0, vy: 0, ship: 0, boat: 0, asked: 0, box: b, first: now, seen: now, best: b.score,
        looks: [1], widths: [b.w], level: 0, base: 0, told: 0, acked: false });
    this.tracks = this.tracks.filter((t) => now - t.seen <= r.lostSec || t.looks.at(-1) || t.looks.at(-2)); // slow devices look less than once a second

    for (const t of this.tracks) {
      t.looks = t.looks.slice(-10); t.widths = t.widths.slice(-5);
      if (t.seen !== now) continue;
      const hits = t.looks.reduce((a, b) => a + b, 0) / t.looks.length;
      const wide = median(t.widths), pct = (100 * wide) / frameWidth;
      if (!t.level) {
        if (now - t.first < r.confirmSec || t.looks.length < 3 || hits < 0.6) continue;
        t.base = wide;
        const [level, why] = this.grade(pct, 1);
        this.raise(t, level, why, now, alerts);
      } else {
        const [level, why] = this.grade(pct, wide / t.base);
        if (level > t.level) this.raise(t, level, why, now, alerts);
      }
    }
    return alerts;
  }

  // Where a ship should be a moment after it was last seen
  where(t, now) {
    const dt = Math.max(0, Math.min(1, now - t.seen));
    return { ...t.box, track: undefined, x: t.box.x + t.vx * dt, y: t.box.y + t.vy * dt };
  }
  // Every look adds a vote, so one odd frame cannot turn a boat into a ship
  vote(t, ship, boat) { t.ship += ship; t.boat += boat; t.asked++; }
  // "Ship" needs clear proof, because a tiny far-off boat can look like anything
  static kind(t) { return Tracker.name(t.ship, t.boat, t.asked); }
  static name(ship, boat, looks = 1) { return ship > 4 * boat && ship > 0.3 * looks ? 'Ship' : 'Boat'; }

  // Call on a timer, even while the video is paused, so an ignored alert still escalates.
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
