// The page's side of the detector: starts the worker, passes it pictures, and falls back to the page itself if workers are blocked.
const within = (seconds, promise, message) => {
  let timer;
  const late = new Promise((_, no) => { timer = setTimeout(() => no(Object.assign(new Error(message), { late: true })), seconds * 1000); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
};
export { within };

function helper(progress) {
  const w = new Worker(new URL('worker.js', import.meta.url), { type: 'module' }), waiting = new Map();
  let next = 1, dead;
  const fail = (m) => { dead = new Error(m); for (const [, no] of waiting.values()) no(dead); waiting.clear(); };
  w.onmessage = ({ data }) => {
    if (data.progress) return progress(data.progress);
    const [ok, no] = waiting.get(data.id) || []; waiting.delete(data.id);
    if (data.error) no?.(new Error(data.error)); else ok?.(data.value);
  };
  w.onerror = (e) => { e.preventDefault(); fail('The background helper stopped.'); };
  return {
    ask: (job, data = {}, move = []) => new Promise((ok, no) => { if (dead) return no(dead); const id = next++; waiting.set(id, [ok, no]); w.postMessage({ id, job, ...data }, move); }),
    end: () => { w.terminate(); fail('Stopped.'); },
  };
}
async function inPage(progress) { // slower to respond, but works everywhere
  const { ShipDetector, forget } = await import('./detector.js');
  let d;
  const jobs = {
    load: async ({ spec, processorOnly }) => { d = await ShipDetector.load(spec, progress, processorOnly); return { device: d.device, size: d.size, family: d.how.family }; },
    loadKind: ({ spec }) => d.loadKind(spec), look: ({ picture, W, H, options }) => d.look(picture, W, H, options), kind: ({ boxes }) => d.kind(boxes), forget: ({ files }) => forget(files),
  };
  return { ask: async (job, data = {}) => jobs[job](data), end() {} };
}

export class Engine {
  static async start(spec, { progress = () => {}, processorOnly = false } = {}) {
    const e = new Engine();
    try {
      e.helper = helper(progress);
      const { gpu } = await within(8, e.helper.ask('hello'), 'The background helper did not start.');
      if (navigator.gpu && !gpu) throw new Error('The graphics chip can only be used from the page.');
    } catch { e.helper?.end(); e.helper = await inPage(progress); }
    try { Object.assign(e, await e.helper.ask('load', { spec, processorOnly })); } catch (err) { e.helper.end(); throw err; }
    e.names = false;
    return e;
  }
  loadKind(spec) { return this.helper.ask('loadKind', { spec }).then(() => { this.names = true; }); }
  look(picture, W, H, options) { return this.helper.ask('look', { picture, W, H, options }, [picture]); }
  kind(boxes) { return this.helper.ask('kind', { boxes: boxes.map(({ x, y, w, h }) => ({ x, y, w, h })) }); }
  forget(files) { return this.helper.ask('forget', { files }).catch(() => {}); }
  end() { this.helper.end(); }
}
