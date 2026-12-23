"""Teaches the Shipwatch model drone, night and thermal views on this computer's NVIDIA graphics card.

Close the window whenever you like; run it again and it carries on. The result is results/ship_m.onnx.
"""
import argparse, copy, ctypes, math, os, sys, time
from pathlib import Path

import cv2
import numpy as np
import torch

import data
from yolox.models.yolo_head import YOLOXHead
from yolox.models.yolo_pafpn import YOLOPAFPN
from yolox.models.yolox import YOLOX

HERE = Path(__file__).resolve().parent
OUT = HERE / "results"
SIZE, EVERY = 640, 16  # pictures per learning step


def say(*a):
    print(*a, flush=True)
    with open(OUT / "log.txt", "a", encoding="utf-8") as f:
        print(time.strftime("%H:%M"), *a, file=f)


def model(start):
    m = YOLOX(YOLOPAFPN(0.67, 0.75), YOLOXHead(80, 0.75))
    for x in m.modules():
        if isinstance(x, torch.nn.BatchNorm2d):
            x.eps, x.momentum = 1e-3, 0.03
    m.load_state_dict(torch.load(start, map_location="cpu", weights_only=False)["model"])  # Megvii's own release file
    for i, c in enumerate(m.head.cls_preds):  # keep only "boat", so it becomes a ship-only model
        k = torch.nn.Conv2d(c.in_channels, 1, 1)
        k.weight.data, k.bias.data = c.weight.data[8:9].clone(), c.bias.data[8:9].clone()
        m.head.cls_preds[i] = k
    m.head.num_classes = 1
    b = m.backbone.backbone  # the first layers only see edges and colours; leaving them alone saves memory
    for layer in (b.stem, b.dark2, b.dark3):
        layer.requires_grad_(False)
    return m


def steady(m, device):
    """Work out the loss in full precision. Half precision overflows here."""
    plain = m.head.get_losses

    def losses(imgs, xs, ys, es, labels, outputs, origin, dtype):
        with torch.autocast(device, enabled=False):
            f = outputs.float()
            f = torch.cat([f[..., :2], f[..., 2:4].clamp(1e-3, 4e3), f[..., 4:].clamp(-30, 30)], -1)
            fl = lambda v: [a.float() for a in v]
            return plain(imgs, fl(xs), fl(ys), fl(es), labels.float(), f, fl(origin), torch.float32)

    m.head.get_losses = losses
    m.train()
    for x in m.modules():
        if isinstance(x, torch.nn.BatchNorm2d):
            x.eval()  # small batches: keep the original statistics
    return m


def fits(m, device, half, n):
    """Does one real step of n pictures fit in memory and give sensible numbers?"""
    try:
        x = torch.rand(n, 3, SIZE, SIZE, device=device) * 255
        y = torch.zeros(n, 60, 5, device=device)
        y[:, :8] = torch.tensor([0, 320.0, 320, 160, 90], device=device)
        for _ in range(2):
            with torch.autocast(device, torch.float16 if device == "cuda" else torch.bfloat16, enabled=half):
                loss = m(x, y)["total_loss"]
            loss.backward()
        ok = bool(torch.isfinite(loss)) and all(torch.isfinite(p.grad).all() for p in m.parameters() if p.grad is not None)
        room = device == "cpu" or torch.cuda.max_memory_allocated() < 0.9 * torch.cuda.get_device_properties(0).total_memory
        return ok and room
    except RuntimeError as e:
        if "out of memory" not in str(e).lower():
            raise
        return False
    finally:
        m.zero_grad(set_to_none=True)
        if device == "cuda":
            torch.cuda.empty_cache()
            torch.cuda.reset_peak_memory_stats()


@torch.no_grad()
def score(m, rows, device):
    """AP50 out of 100, and the share of ships found at the app's 30% level with how many boxes were right."""
    m.eval()
    was, m.head.decode_in_inference = m.head.decode_in_inference, True
    S, ships, right, said = [], 0, 0, 0
    for path, truth in rows:
        a = cv2.imdecode(np.fromfile(path, np.uint8), cv2.IMREAD_COLOR)
        r = SIZE / max(a.shape[:2])
        q = cv2.resize(a, None, fx=r, fy=r, interpolation=cv2.INTER_AREA if r < 1 else cv2.INTER_LINEAR)[:SIZE, :SIZE]
        c = np.full((SIZE, SIZE, 3), 114, np.uint8)
        c[:q.shape[0], :q.shape[1]] = q
        o = m(torch.from_numpy(c.transpose(2, 0, 1)[None].astype(np.float32)).to(device))[0].float().cpu().numpy()
        p = o[:, 4] * o[:, 5]
        k = p > 0.05
        b, p = np.concatenate([o[k, :2] - o[k, 2:4] / 2, o[k, 2:4]], 1) / r, p[k]
        keep = np.array(cv2.dnn.NMSBoxes(b.tolist(), p.tolist(), 0.05, 0.45)).ravel().astype(int) if len(p) else []
        ships += len(truth)
        used = set()
        for j in sorted(keep, key=lambda j: -p[j]):
            x1, y1, x2, y2 = b[j][0], b[j][1], b[j][0] + b[j][2], b[j][1] + b[j][3]
            top = (0, -1)
            for t, (u1, v1, u2, v2) in enumerate(truth):
                w, h = min(x2, u2) - max(x1, u1), min(y2, v2) - max(y1, v1)
                if t not in used and w > 0 and h > 0:
                    top = max(top, (w * h / ((x2 - x1) * (y2 - y1) + (u2 - u1) * (v2 - v1) - w * h), t))
            ok = top[0] >= 0.5
            if ok:
                used.add(top[1])
            S.append((p[j], ok))
            if p[j] >= 0.3:
                said += 1
                right += ok
    m.head.decode_in_inference = was
    if not S or not ships:
        return 0.0, 0.0, 0.0
    S.sort(key=lambda t: -t[0])
    tp = np.cumsum([o for _, o in S])
    pr, rc = tp / np.arange(1, len(S) + 1), tp / ships
    ap = np.mean([pr[rc >= q].max() if (rc >= q).any() else 0 for q in np.linspace(0, 1, 101)])
    return float(100 * ap), float(100 * right / ships), float(100 * right / max(said, 1))


def collect():
    """Every set of pictures. One that cannot be downloaded is left out, with a note."""
    groups, tests = {}, {}

    def get(name, job):
        try:
            return job()
        except OSError as e:
            say(f"The {name} pictures could not be downloaded, so they are left out. {e}")

    for name in ("drone", "surf", "above", "side"):
        groups[name] = get(name, lambda: data.web(name)) or []
    tests["drone videos kept out of training"] = get("test", lambda: data.web("held")) or []
    if x := get("sea drone", lambda: (data.sea("train", data.N_SEA), data.sea("val", data.N_SEA_VAL))):
        groups["sea"], tests["other drone photos"] = x
    if x := get("everyday", data.coco):
        groups["boats"], groups["other"] = x
    groups["drawn"] = [x for x in groups["surf"] + groups["drone"] if not x[1]]  # empty water to draw buoys on
    groups["buoy"] = get("buoy", data.buoys) or []
    if x := get("thermal", data.heat):
        groups["heat"], tests["thermal"] = x[0], data.spread(x[1], 170)
    return groups, {k: v for k, v in tests.items() if v}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--hours", type=float, default=8, help="training time, not counting downloads")
    ap.add_argument("--workers", type=int, default=4)
    args = ap.parse_args()
    OUT.mkdir(exist_ok=True)
    device = "cuda" if torch.cuda.is_available() else "cpu"
    if device == "cuda":
        g = torch.cuda.get_device_properties(0)
        say(f"Graphics card: {g.name}, {g.total_memory / 1e9:.0f} GB")
        torch.backends.cudnn.benchmark = True
    else:
        say("No NVIDIA graphics card was found, so this would take days. Update the NVIDIA driver, restart, and try again.")
        if args.hours > 1 and not os.environ.get("SHIP_CPU"):
            return
    if sys.platform == "win32":
        ctypes.windll.kernel32.SetThreadExecutionState(0x80000001)  # do not sleep while training

    say("Step 1 of 3: getting the pictures. Up to 5 GB the first time.")
    start = data.fetch(data.START, data.DATA / "yolox_m.pth", show=True)
    groups, tests = collect()
    say("Pictures: " + ", ".join(f"{len(v)} {k}" for k, v in groups.items()))
    if not groups.get("drone") and not groups.get("sea"):
        say("Training needs the drone pictures. Check the internet connection and run this again.")
        return

    say("Step 2 of 3: training")
    m = steady(model(start).to(device, memory_format=torch.channels_last), device)
    tries = [(True, 8), (True, 4), (True, 2), (False, 4), (False, 2), (False, 1)] if device == "cuda" else [(True, 4), (True, 2)]
    half, n = next(((h, k) for h, k in tries if fits(m, device, h, k)), (None, None))
    if n is None:
        say("The graphics card does not have enough free memory. Close games and browsers, then run this again.")
        return
    say(f"Working {n} pictures at a time, {'half' if half else 'full'} precision")
    plain = m.head.__dict__.pop("get_losses")  # it cannot be copied
    ema = copy.deepcopy(m).eval()
    m.head.get_losses = plain
    params = [p for p in m.parameters() if p.requires_grad]
    opt = torch.optim.SGD([{"params": [p for p in params if p.ndim > 1], "weight_decay": 5e-4},
                           {"params": [p for p in params if p.ndim <= 1], "weight_decay": 0}], lr=1e-3, momentum=0.9, nesterov=True)
    scaler = torch.amp.GradScaler(device, enabled=half and device == "cuda", init_scale=1024)
    save, spent, step, checked = OUT / "progress.pth", 0.0, 0, False
    if save.exists():
        c = torch.load(save, map_location=device, weights_only=True)
        m.load_state_dict(c["model"]), ema.load_state_dict(c["ema"]), opt.load_state_dict(c["opt"])
        spent, step, checked = c["spent"], c["step"], c["checked"]
        say(f"Carrying on after {spent / 3600:.1f} hours")

    def check():
        nonlocal checked
        s = {k: score(ema, v, device) for k, v in tests.items()}
        say(f"After {spent / 60:.0f} minutes: " + "; ".join(f"{k} score {a:.0f}, finds {f:.0f}% of ships, {c:.0f}% of boxes right" for k, (a, f, c) in s.items()))
        checked = True

    def keep():
        torch.save({"model": m.state_dict(), "ema": ema.state_dict(), "opt": opt.state_dict(), "spent": spent, "step": step, "checked": checked}, save.with_suffix(".new"))
        save.with_suffix(".new").replace(save)

    if not checked:
        check()
    limit, bad, looked, kept, told = args.hours * 3600, 0, spent, spent, 0.0
    each = max(1, EVERY // n)
    loader = torch.utils.data.DataLoader(data.Samples(groups, SIZE, 1 << 30), n, num_workers=args.workers, pin_memory=device == "cuda",
                                         persistent_workers=args.workers > 0, prefetch_factor=3 if args.workers else None)
    clock = time.time()
    for i, (x, y) in enumerate(loader, 1):
        if spent >= limit:
            break
        lr = 1e-3 * min(1, (step + 1) / 100) * (0.03 + 0.97 * (1 + math.cos(math.pi * min(1, spent / limit))) / 2)
        for g in opt.param_groups:
            g["lr"] = lr
        x = x.to(device, non_blocking=True).float().to(memory_format=torch.channels_last)
        with torch.autocast(device, torch.float16 if device == "cuda" else torch.bfloat16, enabled=half):
            loss = m(x, y.to(device, non_blocking=True))["total_loss"]
        if torch.isfinite(loss):
            scaler.scale(loss / each).backward()
        else:
            bad += 1
            opt.zero_grad(set_to_none=True)
            if bad > 200:
                say("The numbers keep going wrong, so training stopped. Send results/log.txt to Claude.")
                return
            continue
        if i % each == 0:
            scaler.unscale_(opt)
            if torch.isfinite(torch.nn.utils.clip_grad_norm_(params, 10)) or half:
                scaler.step(opt)  # skips itself if half precision overflowed
            scaler.update()
            opt.zero_grad(set_to_none=True)
            step += 1
            d = min(0.9985, (1 + step) / (10 + step))
            with torch.no_grad():
                for a, b in zip(ema.state_dict().values(), m.state_dict().values()):
                    if a.dtype.is_floating_point:
                        a.mul_(d).add_(b, alpha=1 - d)
        t = time.time()
        spent, clock = spent + t - clock, t
        if t - told > 20:
            told = t
            print(f"\r  {100 * spent / limit:.0f}% done, about {max(0, limit - spent) / 60:.0f} minutes left, error {loss.item():.2f}   ", end="", flush=True)
        if spent - looked > min(1800, limit / 4):
            looked = spent
            print()
            check()
            keep()
            m.head.training = True
            clock = time.time()
        elif spent - kept > 600:
            kept = spent
            keep()
            clock = time.time()
    print()
    check()
    keep()
    torch.save(ema.state_dict(), OUT / "ship_m.pth")

    say("Step 3 of 3: saving the finished model")
    ema = ema.float().cpu().eval()
    ema.head.decode_in_inference = False
    torch.onnx.export(ema, torch.zeros(1, 3, SIZE, SIZE), str(OUT / "ship_m.onnx"), input_names=["images"], output_names=["output"], opset_version=17, dynamo=False)
    say(f"Finished. The new model is {OUT / 'ship_m.onnx'}")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\nStopped. Run this again to carry on.")
