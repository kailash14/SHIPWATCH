"""Ship detector: YOLOX (Apache-2.0) on ONNX Runtime. Runs fully offline."""
import cv2
import numpy as np
import onnxruntime as ort

BOAT = 8  # "boat" in the COCO label list; it covers ships of every size
NAMES = ("person bicycle car motorcycle airplane bus train truck boat traffic_light fire_hydrant "
         "stop_sign parking_meter bench bird cat dog horse sheep cow elephant bear zebra giraffe "
         "backpack umbrella handbag tie suitcase frisbee skis snowboard sports_ball kite baseball_bat "
         "baseball_glove skateboard surfboard tennis_racket bottle wine_glass cup fork knife spoon "
         "bowl banana apple sandwich orange broccoli carrot hot_dog pizza donut cake chair couch "
         "potted_plant bed dining_table toilet tv laptop mouse remote keyboard cell_phone microwave "
         "oven toaster sink refrigerator book clock vase scissors teddy_bear hair_drier toothbrush").split()


class ShipDetector:
    def __init__(self, path):
        want = ["CUDAExecutionProvider", "DmlExecutionProvider", "CPUExecutionProvider"]
        have = ort.get_available_providers()
        self.sess = ort.InferenceSession(str(path), providers=[p for p in want if p in have])
        self.device = self.sess.get_providers()[0].replace("ExecutionProvider", "")
        inp = self.sess.get_inputs()[0]
        self.name, (self.h, self.w) = inp.name, inp.shape[2:]
        grids, strides = [], []
        for s in (8, 16, 32):
            ys, xs = np.mgrid[0:self.h // s, 0:self.w // s]
            grids.append(np.stack((xs, ys), -1).reshape(-1, 2))
            strides.append(np.full((xs.size, 1), s))
        self.grid = np.concatenate(grids).astype(np.float32)
        self.stride = np.concatenate(strides).astype(np.float32)

    def _run(self, img, floor):
        """Best-scoring class per box, so a bus that looks 10% like a boat is not called a boat."""
        h, w = img.shape[:2]
        r = min(self.h / h, self.w / w)
        canvas = np.full((self.h, self.w, 3), 114, np.uint8)
        small = cv2.resize(img, (max(1, int(w * r)), max(1, int(h * r))))
        canvas[:small.shape[0], :small.shape[1]] = small
        out = self.sess.run(None, {self.name: canvas.transpose(2, 0, 1)[None].astype(np.float32)})[0][0]
        cls = out[:, 5:].argmax(1)
        ship = BOAT if out.shape[1] > 6 else 0  # our own models know only one thing: ships
        score = out[:, 4] * out[np.arange(len(out)), 5 + cls]
        keep = (cls == ship) & (score >= floor)
        o, g, s = out[keep], self.grid[keep], self.stride[keep]
        xy, wh = (o[:, :2] + g) * s / r, np.exp(o[:, 2:4]) * s / r
        return np.concatenate((xy - wh / 2, wh), 1), score[keep]

    def _zoomed(self, img, threshold):
        H, W = img.shape[:2]
        boxes, scores = [np.zeros((0, 4))], [np.zeros(0)]
        tw, th = int(W * 0.4), int(H * 0.6)
        for y in (0, H - th):
            for x in (0, int(W * 0.3), W - tw):
                b, s = self._run(img[y:y + th, x:x + tw], threshold)
                e = W * 0.004  # half a ship at a window's edge is seen whole in the next window
                whole = ~(((x > 0) & (b[:, 0] < e)) | ((x + tw < W - 1) & (b[:, 0] + b[:, 2] > tw - e))
                          | ((y > 0) & (b[:, 1] < e)) | ((y + th < H - 1) & (b[:, 1] + b[:, 3] > th - e)))
                boxes.append(b[whole] + np.array([x, y, 0, 0]))
                scores.append(s[whole])
        return np.concatenate(boxes), np.concatenate(scores)

    def passes(self, img, threshold=0.4, far=False, turned=False):
        """The boxes of the whole-picture look, and those of the zoomed and turned looks."""
        H, W = img.shape[:2]
        whole = self._run(img, threshold)
        extra = [self._zoomed(img, threshold)] if far else []
        if turned:  # a quarter turn clockwise, then the boxes are turned back
            side = cv2.rotate(img, cv2.ROTATE_90_CLOCKWISE)
            for b, s in [self._run(side, threshold)] + ([self._zoomed(side, threshold)] if far else []):
                extra.append((np.stack((b[:, 1], H - b[:, 0] - b[:, 2], b[:, 3], b[:, 2]), 1), s))
        tidy = []
        for b, s in (whole, [np.concatenate(v) for v in zip(*extra)] if extra else (np.zeros((0, 4)), np.zeros(0))):
            xy, end = np.maximum(b[:, :2], 0), np.minimum(b[:, :2] + b[:, 2:], [W, H])
            rows = [(float(p), float(x), float(y), float(u - x), float(v - y)) for p, (x, y), (u, v) in zip(s, xy, end)]
            tidy.append(sorted((r for r in rows if r[3] > 1 and r[4] > 1), reverse=True))
        return tidy

    @staticmethod
    def merge(whole, extra, sure=0.0):
        """Whole-picture ships always stay, even a big one behind a small one. The other looks only add new ones."""
        keep = []
        clear, faint = [[r for r in v if r[0] >= sure] for v in (whole, extra)], [r for r in whole + extra if r[0] < sure]
        for rows, strict in ((clear[0], False), (clear[1], True), (faint, True)):  # faint ones last, so they never hide a clear one
            for p, x, y, w, h in rows:
                for _, a, b, c, d in keep:
                    both = max(0, min(x + w, a + c) - max(x, a)) * max(0, min(y + h, b + d) - max(y, b))
                    if both > 0.45 * (w * h + c * d - both) or (strict and both > 0.7 * min(w * h, c * d)):
                        break
                else:
                    keep.append((p, x, y, w, h))
        return [dict(x=x, y=y, w=w, h=h, score=p, **({"faint": True} if p < sure else {})) for p, x, y, w, h in sorted(keep, reverse=True)]

    def detect(self, img, threshold=0.4, far=False, turned=False):
        """Return [{x, y, w, h, score}] in pixels.

        far: also scan six zoomed-in windows. turned: also look with the picture on its side,
        because from a drone a boat can point straight up or down the picture.
        """
        return self.merge(*self.passes(img, threshold, far, turned))
