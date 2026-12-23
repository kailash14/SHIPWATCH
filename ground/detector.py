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

    def detect(self, img, threshold=0.4, far=False):
        """Return [{x, y, w, h, score}] in pixels. far=True also scans zoomed-in tiles."""
        H, W = img.shape[:2]
        boxes, scores = self._run(img, threshold)
        boxes, scores = [boxes], [scores]
        if far:
            tw, th = int(W * 0.4), int(H * 0.6)
            for y in (0, H - th):
                for x in (0, int(W * 0.3), W - tw):
                    b, s = self._run(img[y:y + th, x:x + tw], threshold)
                    e = W * 0.004  # half a ship at a window's edge is seen whole in the next window
                    whole = ~(((x > 0) & (b[:, 0] < e)) | ((x + tw < W - 1) & (b[:, 0] + b[:, 2] > tw - e))
                              | ((y > 0) & (b[:, 1] < e)) | ((y + th < H - 1) & (b[:, 1] + b[:, 3] > th - e)))
                    boxes.append(b[whole] + np.array([x, y, 0, 0]))
                    scores.append(s[whole])
        boxes, scores = np.concatenate(boxes), np.concatenate(scores)
        if not len(boxes):
            return []
        found = []
        for i in np.array(cv2.dnn.NMSBoxes(boxes.tolist(), scores.tolist(), threshold, 0.45)).ravel():
            x, y, w, h = boxes[i]
            x2, y2 = min(W, x + w), min(H, y + h)
            x, y = max(0, x), max(0, y)
            if x2 - x >= 2 and y2 - y >= 2:
                found.append(dict(x=float(x), y=float(y), w=float(x2 - x), h=float(y2 - y), score=float(scores[i])))
        return sorted(found, key=lambda d: -d["score"])
