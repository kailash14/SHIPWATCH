// Alert rules. No drawing, no model: numbers in, alerts out, so it can be tested alone.
export const DEFAULTS = {
  confirmSec: 2,     // a ship must be seen for this long before anyone is told
  nearPct: 25,       // level 2: ship fills this % of the picture width
  veryNearPct: 50,   // level 3
  growth: 1.4,       // level 2: ship looks this many times wider than when first confirmed
  ackSec: 120,       // level 3: nobody answered within this time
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
    const r = this.rules, alerts = [], free = new Set(boxes);
    const pairs = [];
    for (const t of this.tracks) for (const b of boxes) {
      const o = overlap(t.box, b), g = gap(t.box, b);
      if (o > 0.15 || g < 0.6) pairs.push([o - g * 0.1, t, b]);
    }
    const used = new Set();
    for (const [, t, b] of pairs.sort((p, q) => q[0] - p[0])) {
      if (used.has(t) || !free.has(b)) continue;
      used.add(t); free.delete(b);
      t.box = b; t.seen = now; t.looks.push(1); t.widths.push(b.w);
      if (b.score > t.best) t.best = b.score;
    }
    for (const t of this.tracks) if (!used.has(t)) t.looks.push(0);
    for (const b of free)
      this.tracks.push({ id: this.next++, box: b, first: now, seen: now, best: b.score,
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

  // Call on a timer, even while the video is paused, so an ignored alert still escalates.
  escalate(now) {
    const alerts = [];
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
    return [1, 'ship seen'];
  }
  raise(t, level, why, now, alerts) {
    if (!t.level) t.told = now;
    if (level > t.level) t.acked = false;
    t.level = level;
    alerts.push({ id: t.id, level, why, score: t.box.score, box: t.box });
  }
}
