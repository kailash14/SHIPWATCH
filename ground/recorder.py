#!/usr/bin/env python3
"""Watches a camera and saves pictures only while a ship or boat is in view.

Runs where the camera can be reached (a laptop or a small computer on site), not in the cloud.
Good for collecting real footage to train on: two quiet days become a few folders of boats.

  pip install onnxruntime opencv-python numpy
  python ground/recorder.py "http://USER:PASS@1.2.3.4:84/mjpg/1/video.mjpg"

It keeps going until you press Control+C, or --hours pass, or --max-gb is reached.
Each sighting is one folder of JPEGs under recordings/, with a boxes.json for later labelling.
"""
import argparse, json, os, sys, time, urllib.request, base64, collections, signal
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

import cv2
import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import detector as det  # ground/detector.py


def model_bytes(name, models_dir):
    book = json.loads((models_dir / "models.json").read_text())
    pick = next((m for m in book["models"] if m["id"] == name), None) or next(m for m in book["models"] if m["id"] == book["start"])
    return b"".join((models_dir / f).read_bytes() for f in pick["files"]), pick["id"]


def load_detector(name, models_dir):
    """The app stores a model split into .bin parts; join them and hand a real .onnx to the detector."""
    raw, used = model_bytes(name, models_dir)
    tmp = HERE / f".{used}.onnx"
    tmp.write_bytes(raw)
    try:
        return det.ShipDetector(tmp), used
    finally:
        tmp.unlink(missing_ok=True)


def frames(url, timeout):
    """Yield pictures from a camera. Handles an MJPEG stream, a repeating JPEG snapshot, and (through OpenCV) RTSP."""
    parts = urlsplit(url)
    headers = {"User-Agent": "shipwatch-recorder"}
    if "@" in parts.netloc:  # user:pass@host -> Basic auth header
        creds, host = parts.netloc.rsplit("@", 1)
        headers["Authorization"] = "Basic " + base64.b64encode(creds.encode()).decode()
        url = urlunsplit((parts.scheme, host, parts.path, parts.query, parts.fragment))
        parts = urlsplit(url)

    if parts.scheme in ("rtsp", "rtmp") or parts.path.lower().endswith((".mp4", ".avi", ".mkv")):
        cap = cv2.VideoCapture(url)
        if not cap.isOpened():
            raise OSError("OpenCV could not open this stream. For RTSP, check the address, and that ffmpeg is installed.")
        while True:
            ok, img = cap.read()
            if not ok:
                cap.release(); raise OSError("the stream stopped")
            yield img
        return

    req = urllib.request.Request(url, headers=headers)
    r = urllib.request.urlopen(req, timeout=timeout)
    kind = r.headers.get("Content-Type", "")
    if "multipart" not in kind:  # a single snapshot: fetch it again and again
        while True:
            data = urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=timeout).read()
            img = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
            if img is not None:
                yield img
            time.sleep(0.2)
    buf = b""  # MJPEG: pull whole JPEGs out of the stream, between the FFD8 and FFD9 markers
    while True:
        chunk = r.read(8192)
        if not chunk:
            raise OSError("the stream ended")
        buf += chunk
        while True:
            a = buf.find(b"\xff\xd8"); b = buf.find(b"\xff\xd9", a + 2)
            if a < 0 or b < 0:
                break
            img = cv2.imdecode(np.frombuffer(buf[a:b + 2], np.uint8), cv2.IMREAD_COLOR)
            buf = buf[b + 2:]
            if img is not None:
                yield img
        if len(buf) > 8_000_000:
            buf = b""  # a corrupt stretch: start clean rather than grow without end


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("url", help="the camera address (MJPEG, snapshot JPEG, or rtsp://)")
    ap.add_argument("--out", default="recordings", help="where to save (default recordings/)")
    ap.add_argument("--model", default="drone", help="which model to detect with (default drone)")
    ap.add_argument("--models-dir", default=str(HERE.parent / "web" / "models"))
    ap.add_argument("--min", type=float, default=0.3, help="how sure the model must be, 0 to 1")
    ap.add_argument("--every", type=float, default=1.0, help="seconds between checks; 1 is plenty for ships")
    ap.add_argument("--confirm", type=int, default=3, help="checks with a boat, out of the last 5, before saving")
    ap.add_argument("--preroll", type=float, default=3.0, help="seconds to keep from just before a sighting")
    ap.add_argument("--cooldown", type=float, default=6.0, help="seconds of empty sea that end a sighting")
    ap.add_argument("--hours", type=float, default=48.0, help="stop after this long")
    ap.add_argument("--max-gb", type=float, default=20.0, help="stop when the folder reaches this size")
    ap.add_argument("--far", action="store_true", help="also scan zoomed-in windows (slower, finds smaller boats)")
    ap.add_argument("--quiet", action="store_true")
    a = ap.parse_args()

    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    shots = det.ShipDetector  # fail early with a clear message if the model cannot load
    try:
        model, used = load_detector(a.model, Path(a.models_dir))
    except Exception as e:
        sys.exit(f"The model could not load: {e}")
    print(f"Watching with the '{used}' model on this computer's {model.device}. Press Control+C to stop.", flush=True)

    recent = collections.deque(maxlen=5)                       # was a boat seen in each of the last few checks
    pre = collections.deque(maxlen=max(1, int(a.preroll / a.every) + 1))  # frames kept from just before
    event = None                                               # the sighting being saved now
    saved_frames = saved_events = 0
    size_gb = lambda: sum(f.stat().st_size for f in out.rglob("*") if f.is_file()) / 1e9
    stop = {"now": False}
    signal.signal(signal.SIGINT, lambda *_: stop.update(now=True))
    started, last_check, last_log = time.time(), 0.0, 0.0

    def write(img, boxes, when):
        nonlocal saved_frames
        name = when.strftime("%H%M%S_") + f"{int(when.microsecond/1000):03d}.jpg"
        cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 92])[1].tofile(str(event["dir"] / name))
        event["boxes"][name] = [[round(b["x"]), round(b["y"]), round(b["w"]), round(b["h"]), round(b["score"], 3)] for b in boxes]
        saved_frames += 1

    try:
        for img in frames(a.url, timeout=max(10, a.every + 5)):
            if stop["now"] or time.time() - started > a.hours * 3600:
                break
            now = time.time()
            if now - last_check < a.every:
                continue
            last_check = now
            when = datetime.now()
            boxes = model.detect(img, a.min, far=a.far)
            here = len(boxes) > 0
            recent.append(here)
            pre.append((img.copy(), boxes, when))

            if event is None and sum(recent) >= a.confirm:      # a boat has stayed: a new sighting starts
                if size_gb() >= a.max_gb:
                    print(f"Reached {a.max_gb} GB, so recording stopped. Move or delete {out} to keep going.", flush=True)
                    break
                folder = out / when.strftime("%Y-%m-%d_%H%M%S")
                folder.mkdir(parents=True, exist_ok=True)
                event = {"dir": folder, "boxes": {}, "last": now}
                saved_events += 1
                for fimg, fbox, fwhen in pre:                   # keep the moments just before it was sure
                    write(fimg, fbox, fwhen)
                print(f"Sighting {saved_events}: {folder.name}", flush=True)
            elif event is not None:
                write(img, boxes, when)
                if here:
                    event["last"] = now
                elif now - event["last"] >= a.cooldown:         # empty sea for a while: the sighting ends
                    (event["dir"] / "boxes.json").write_text(json.dumps(event["boxes"], indent=0))
                    event = None

            if not a.quiet and now - last_log > 20:
                last_log = now
                print(f"  {(now - started) / 3600:.1f} h watched, {saved_events} sightings, {saved_frames} pictures, {size_gb():.2f} GB", flush=True)
    except OSError as e:
        print(f"The camera stopped: {e}", flush=True)
    finally:
        if event is not None:
            (event["dir"] / "boxes.json").write_text(json.dumps(event["boxes"], indent=0))
    print(f"Done. {saved_events} sightings, {saved_frames} pictures in {out} ({size_gb():.2f} GB).", flush=True)


if __name__ == "__main__":
    main()
