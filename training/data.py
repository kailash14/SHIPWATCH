"""Downloads free sea, drone and thermal pictures, and turns them into training samples."""
import hashlib, json, random, sys, time, urllib.parse, urllib.request, zipfile
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import cv2
import numpy as np
import torch

HERE = Path(__file__).resolve().parent
DATA = HERE / "data"
SEA = "https://cloud.cs.uni-tuebingen.de/public.php/dav/files/ZZxX65FGnQ8zjBP/Compressed%20Version/"
SEA_SUM = {"train": "5706b042f6b6c50267ed06076b8c27594ff4da76569edbd99ed53ed8bfa1db95",
           "val": "9e965c832263e6b9b9dd299637833e5b93924ecf9a1780b16fbd7c53e4a63f5e"}
COCO = "http://images.cocodataset.org/"
HEAT = "https://github.com/alemamm/macvi26-thermal-od/releases/download/dataset-v1/macvi26_thermal_object_detection_dataset.zip"
HEAT_SUM = "e41fa7098563fe0f23136d1f33d9f6f9bb299f4963b0f33a5277930237cd0155"
START = "https://github.com/Megvii-BaseDetection/YOLOX/releases/download/0.1.1rc0/yolox_m.pth"
N_SEA, N_SEA_VAL, N_BOATS, N_OTHER = 4500, 400, 3000, 2500


# ---------- downloading: slow links are retried, finished files are kept ----------
def fetch(url, path, tries=4, checksum=None, show=False):
    path = Path(path)
    if path.exists():
        return path
    path.parent.mkdir(parents=True, exist_ok=True)
    part = path.with_name(path.name + ".part")
    for n in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "shipwatch-training"})
            with urllib.request.urlopen(req, timeout=60) as r, open(part, "wb") as f:
                total, got, said = int(r.headers.get("Content-Length") or 0), 0, 0
                while block := r.read(1 << 18):
                    f.write(block)
                    got += len(block)
                    if show and time.time() - said > 2:
                        said = time.time()
                        print(f"\r  {path.name}: {got / 1e6:.0f} of {total / 1e6:.0f} MB   ", end="", flush=True)
            if total and got != total:
                raise OSError("the download was cut short")
            if checksum and hashlib.sha256(part.read_bytes()).hexdigest() != checksum:
                raise OSError("the file is not the one expected")
            part.replace(path)
            if show:
                print(f"\r  {path.name}: done                    ")
            return path
        except OSError as e:
            if n == tries - 1:
                raise OSError(f"{url}: {e}") from e
            time.sleep(3 * (n + 1))


def picture(url, path, longest=2560):
    """Keep big drone photos at 2560 pixels, which is plenty and loads four times faster."""
    path = Path(path)
    if path.exists():
        return
    raw = fetch(url, path.with_suffix(".raw"))
    img = cv2.imdecode(np.fromfile(raw, np.uint8), cv2.IMREAD_COLOR)
    if img is None:
        raw.unlink()
        raise OSError(f"{url}: not a picture")
    k = longest / max(img.shape[:2])
    if k < 1:
        img = cv2.resize(img, None, fx=k, fy=k, interpolation=cv2.INTER_AREA)
    cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 92])[1].tofile(path)
    raw.unlink()


def pictures(name, jobs):
    """jobs: [(url, path)]. A few failures are fine; many are not."""
    todo = [(u, p) for u, p in jobs if not Path(p).exists()]
    if not todo:
        return
    print(f"{name}: downloading {len(todo)} pictures")
    failed, t0 = [], time.time()
    with ThreadPoolExecutor(8) as pool:
        waiting = {pool.submit(picture, u, p): p for u, p in todo}
        for i, w in enumerate(as_completed(waiting), 1):
            if w.exception():
                failed.append(str(w.exception()))
                if len(failed) == 40 and len(failed) > i / 2:
                    pool.shutdown(cancel_futures=True, wait=False)
                    raise OSError(f"{name} cannot be reached: {failed[-1]}")
            if i % 50 == 0 or i == len(todo):
                print(f"\r  {i} of {len(todo)}, about {(time.time() - t0) / i * (len(todo) - i) / 60:.0f} minutes left   ", end="", flush=True)
    print(f"\n  {len(failed)} could not be downloaded" if failed else "")


def spread(items, n):
    """An even sample across the list: neighbouring drone photos are nearly the same picture."""
    return items if len(items) <= n else [items[int(i * len(items) / n)] for i in range(n)]


# ---------- the four collections; each returns [(path, [[x1, y1, x2, y2], ...])] ----------
def boxes_by_image(d, wanted):
    out = {i["id"]: [] for i in d["images"]}
    for a in d["annotations"]:
        x, y, w, h = a["bbox"]
        if a["category_id"] in wanted and not a.get("iscrowd") and w > 1 and h > 1:
            out[a["image_id"]].append([x, y, x + w, y + h])
    return out


def sea(part, n):
    f = fetch(f"{SEA}annotations/instances_{part}.json", DATA / f"sea_{part}.json", checksum=SEA_SUM[part], show=True)
    d = json.loads(f.read_text())
    ids = [c["id"] for c in d["categories"] if c["name"].lower().replace(" ", "") in ("boat", "jetski")]
    b = boxes_by_image(d, ids)
    imgs = sorted(d["images"], key=lambda i: i["id"])
    pick = spread([i for i in imgs if b[i["id"]]], int(n * 0.9)) + spread([i for i in imgs if not b[i["id"]]], n - int(n * 0.9))
    place = lambda i: DATA / f"sea_{part}" / f"{i['id']}.jpg"
    pictures(f"Drone photos of the sea, {part}", [(f"{SEA}images/{part}/{urllib.parse.quote(Path(i['file_name']).name)}", place(i)) for i in pick])
    out = []
    for i in pick:
        if place(i).exists():
            k = min(1, 2560 / max(i["width"], i["height"]))
            out.append((str(place(i)), [[v * k for v in x] for x in b[i["id"]]]))
    return out


def coco():
    small = DATA / "coco_boats.json"
    if not small.exists():
        z = fetch(COCO + "annotations/annotations_trainval2017.zip", DATA / "coco.zip", show=True)
        print("  reading the labels, about a minute")
        d = json.loads(zipfile.ZipFile(z).read("annotations/instances_train2017.json"))
        boat = next(c["id"] for c in d["categories"] if c["name"] == "boat")
        b = boxes_by_image(d, [boat])
        any_boat = {a["image_id"] for a in d["annotations"] if a["category_id"] == boat}
        r = random.Random(0)
        yes, no = [i for i in d["images"] if b[i["id"]]], [i for i in d["images"] if i["id"] not in any_boat]
        yes, no = r.sample(yes, min(N_BOATS, len(yes))), r.sample(no, N_OTHER)
        small.write_text(json.dumps([[i["file_name"], b[i["id"]]] for i in yes + no]))
    rows = json.loads(small.read_text())
    pictures("Everyday photos with and without boats", [(f"{COCO}train2017/{n}", DATA / "coco" / n) for n, _ in rows])
    out = [(str(DATA / "coco" / n), b) for n, b in rows if (DATA / "coco" / n).exists()]
    return [x for x in out if x[1]], [x for x in out if not x[1]]


def heat():
    folder = DATA / "heat"
    if not (folder / "ready").exists():
        z = fetch(HEAT, DATA / "heat.zip", checksum=HEAT_SUM, show=True)
        with zipfile.ZipFile(z) as f:
            for n in f.namelist():
                name = Path(n).name
                split = next((s for s in ("train", "val") if f"/{s}/" in n or name == f"instances_{s}.json"), None)
                if split and not n.startswith("__MACOSX") and name and not name.startswith("."):
                    to = folder / (name if name.endswith(".json") else f"{split}/{name}")
                    to.parent.mkdir(parents=True, exist_ok=True)
                    to.write_bytes(f.read(n))
        (folder / "ready").write_text("ok")
    out = []
    for split in ("train", "val"):
        d = json.loads((folder / f"instances_{split}.json").read_text())
        b = boxes_by_image(d, [0])
        out.append([(str(folder / split / Path(i["file_name"]).name), b[i["id"]]) for i in d["images"]])
    return out


# ---------- picture effects ----------
def night(a, r):
    x = (a / 255.0) ** 2.2 * r.uniform(0.03, 0.35) * r.uniform(0.7, 1.3, 3)
    k = r.uniform(80, 900)
    x = r.poisson(np.clip(x, 0, 1) * k) / k + r.normal(0, r.uniform(0.001, 0.012), a.shape)
    return (np.clip(x * r.uniform(1, 5), 0, 1) ** (1 / 2.2) * 255).astype(np.uint8)


def thermal(a, r):
    g = (a * r.dirichlet((1, 1, 1))).sum(2).astype(np.float32)
    h, w = g.shape
    k = min(1, r.uniform(250, 700) / w)
    g = cv2.GaussianBlur(cv2.resize(g, None, fx=k, fy=k, interpolation=cv2.INTER_AREA), (0, 0), r.uniform(0.3, 1.4))
    if r.random() < 0.5:
        g = 255 - g
    lo, hi = np.percentile(g, (r.uniform(0, 3), r.uniform(96, 100)))
    g = np.clip((g - lo) / (hi - lo + 1), 0, 1) ** r.uniform(0.6, 1.7) * r.uniform(90, 240) + r.uniform(0, 60)
    g = np.clip(cv2.resize((g + r.normal(0, r.uniform(1, 10), g.shape)).astype(np.float32), (w, h)), 0, 255).astype(np.uint8)
    return cv2.cvtColor(g, cv2.COLOR_GRAY2BGR)


def haze(a, r):
    t = r.uniform(0.25, 0.8)
    return np.clip(cv2.GaussianBlur(a * t + r.uniform(150, 235) * (1 - t), (0, 0), r.uniform(0.3, 1.5)), 0, 255).astype(np.uint8)


class Samples(torch.utils.data.Dataset):
    """An endless mix, mostly daylight: 48% drone, 32% everyday boats, 15% no boats, 5% real thermal."""

    def __init__(self, groups, size, count):
        self.groups, self.size, self.count = groups, size, count

    def __len__(self):
        return self.count

    def __getitem__(self, i):
        cv2.setNumThreads(0)
        r, z = np.random.default_rng(), self.size
        kinds = [k for k in ("sea", "boats", "other", "heat") if self.groups[k]]
        p = np.array([{"sea": 0.48, "boats": 0.32, "other": 0.15, "heat": 0.05}[k] for k in kinds])
        kind = str(r.choice(kinds, p=p / p.sum()))
        path, b = self.groups[kind][r.integers(len(self.groups[kind]))]
        a, b = cv2.imdecode(np.fromfile(path, np.uint8), cv2.IMREAD_COLOR), np.array(b, np.float32).reshape(-1, 4)
        H, W = a.shape[:2]
        # Cut a window, the way the app zooms in to look for small ships
        if r.random() < {"sea": 0.8, "boats": 0.35, "other": 0.35, "heat": 0.4}[kind]:
            f = r.uniform(0.25, 0.8) if kind == "sea" else r.uniform(0.4, 0.85)
            w, h = int(W * f), int(H * min(1, f * r.uniform(0.9, 1.5)))
            if len(b) and r.random() < 0.85:
                t = b[r.integers(len(b))]
                cx, cy = (t[0] + t[2]) / 2 + w * r.uniform(-0.45, 0.45), (t[1] + t[3]) / 2 + h * r.uniform(-0.45, 0.45)
            else:
                cx, cy = r.uniform(0, W), r.uniform(0, H)
            x0, y0 = int(np.clip(cx - w / 2, 0, W - w)), int(np.clip(cy - h / 2, 0, H - h))
            area = (b[:, 2] - b[:, 0]) * (b[:, 3] - b[:, 1])
            a, b = a[y0:y0 + h, x0:x0 + w], b - [x0, y0, x0, y0]
            b[:, [0, 2]], b[:, [1, 3]] = b[:, [0, 2]].clip(0, w), b[:, [1, 3]].clip(0, h)
            b = b[(b[:, 2] - b[:, 0]) * (b[:, 3] - b[:, 1]) > 0.25 * area]
            H, W = a.shape[:2]
        if r.random() < 0.5:
            a = a[:, ::-1]
            b[:, [0, 2]] = W - b[:, [2, 0]]
        turn = r.uniform(-30, 30) if r.random() < 0.4 else 0
        an = np.deg2rad(turn)
        co, si = abs(np.cos(an)), abs(np.sin(an))
        s = z / max(W * co + H * si, H * co + W * si) * (r.uniform(0.35, 0.8) if kind == "boats" and r.random() < 0.35 else r.uniform(0.75, 1.3))
        M = cv2.getRotationMatrix2D((W / 2, H / 2), turn, s)
        M[0, 2] += z / 2 - W / 2 + r.uniform(-0.12, 0.12) * z
        M[1, 2] += z / 2 - H / 2 + r.uniform(-0.12, 0.12) * z
        if s < 0.5:  # shrink first, or fine detail turns to noise
            k = s * 1.5
            small = cv2.resize(a, None, fx=k, fy=k, interpolation=cv2.INTER_AREA)
            S = M @ np.array([[W / small.shape[1], 0, 0], [0, H / small.shape[0], 0], [0, 0, 1.0]])
            c = cv2.warpAffine(small, S, (z, z), flags=cv2.INTER_LINEAR, borderValue=(114,) * 3)
        else:
            c = cv2.warpAffine(np.ascontiguousarray(a), M, (z, z), flags=cv2.INTER_LINEAR, borderValue=(114,) * 3)
        if kind != "heat":
            q = r.random()
            c = night(c, r) if q < 0.04 else thermal(c, r) if q < 0.08 else haze(c, r) if q < 0.2 else c
        if r.random() < 0.6:
            c = np.clip(c * r.uniform(0.6, 1.4) + r.uniform(-25, 25), 0, 255).astype(np.uint8)
        L, j = np.zeros((60, 5), np.float32), 0
        for x1, y1, x2, y2 in b:
            if j == len(L):
                break
            u, w, h = M @ [(x1 + x2) / 2, (y1 + y2) / 2, 1], x2 - x1, y2 - y1
            ww, hh = np.hypot(w * co, h * si) * s, np.hypot(w * si, h * co) * s
            X1, X2, Y1, Y2 = max(0, u[0] - ww / 2), min(z, u[0] + ww / 2), max(0, u[1] - hh / 2), min(z, u[1] + hh / 2)
            if X2 - X1 > 3 and Y2 - Y1 > 3 and (X2 - X1) * (Y2 - Y1) > 0.3 * ww * hh:
                L[j] = [0, (X1 + X2) / 2, (Y1 + Y2) / 2, X2 - X1, Y2 - Y1]
                j += 1
        return torch.from_numpy(c.transpose(2, 0, 1).copy()), torch.from_numpy(L)
