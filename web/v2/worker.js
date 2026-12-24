// Keeps the models off the page's own thread, so video and buttons stay smooth while it works.
import { ShipDetector, forget } from './detector.js';
let d;
const JOBS = {
  hello: () => ({ gpu: !!navigator.gpu }),
  load: async ({ spec, processorOnly }) => { d = await ShipDetector.load(spec, (n) => postMessage({ progress: n }), processorOnly); return { device: d.device, size: d.size, family: d.how.family }; },
  loadKind: ({ spec }) => d.loadKind(spec),
  look: ({ picture, W, H, options }) => d.look(picture, W, H, options),
  kind: ({ boxes }) => d.kind(boxes),
  forget: ({ files }) => forget(files),
};
onmessage = async ({ data }) => {
  try { postMessage({ id: data.id, value: await JOBS[data.job](data) }); } catch (e) { postMessage({ id: data.id, error: e.message }); }
};
