#!/usr/bin/env python3
"""Puts a model into the app, or replaces its weights. No code has to change.

  python tools/add_model.py training/results/ship_m.onnx --name "Drone 2" --start
  python tools/add_model.py new_weights.onnx --id drone          (same model, new weights)
  python tools/add_model.py --list
  python tools/add_model.py --remove tiny

Reads YOLOX, YOLOv8 to v12, YOLOv10, YOLO26 and RF-DETR files in ONNX format, with a square picture.
Needs: pip install onnx onnxruntime
"""
import argparse, hashlib, json, re, sys
from pathlib import Path

MODELS = Path(__file__).resolve().parent.parent / "web" / "models"
LIST = MODELS / "models.json"
PART = 20_000_000  # bytes in one file; many hosts refuse bigger ones
SHIPS = re.compile(r"\b(boat|ship|vessel|jet ?-?ski|ferry|yacht|barge|tanker|cargo|canoe|kayak|dinghy|warship|sailboat)s?\b", re.I)


def shrink(model, bits):
    """Stores the big tables of numbers in 8 or 16 bits. They are turned back into 32 bits when the model starts,
    so it runs at the same speed and only the download gets smaller."""
    import numpy as np
    from onnx import TensorProto, helper, numpy_helper as nh
    graph = model.graph
    table = {i.name: i for i in graph.initializer}
    for node in list(graph.node):  # one stored in 16 bits already: open it up first
        if node.op_type == "Cast" and node.input[0] in table and table[node.input[0]].data_type == TensorProto.FLOAT16:
            wide = nh.to_array(table[node.input[0]]).astype(np.float32)
            table[node.input[0]].CopyFrom(nh.from_array(wide, node.output[0]))
            graph.node.remove(node)
    if bits == 32:
        return model
    kept, first = [], []
    for item in graph.initializer:
        a = nh.to_array(item)
        n = item.name
        if a.dtype != np.float32 or a.size < 512:
            kept.append(item)
        elif bits == 16 or a.ndim < 2:
            kept.append(nh.from_array(a.astype(np.float16), n + "_s"))
            first.append(helper.make_node("Cast", [n + "_s"], [n], to=TensorProto.FLOAT))
        else:  # one scale for each output channel keeps the loss tiny
            scale = np.abs(a).max(axis=tuple(range(1, a.ndim)), keepdims=True) / 127
            scale[scale == 0] = 1
            kept += [nh.from_array(np.round(a / scale).astype(np.int8), n + "_s"), nh.from_array(scale.astype(np.float32), n + "_k")]
            first += [helper.make_node("Cast", [n + "_s"], [n + "_f"], to=TensorProto.FLOAT), helper.make_node("Mul", [n + "_f", n + "_k"], [n])]
    rest = list(graph.node)
    del graph.initializer[:], graph.node[:]
    graph.initializer.extend(kept)
    graph.node.extend(first + rest)
    return model


def look(data, size):
    """The model's answer to a made-up picture, or None when ONNX Runtime is not installed."""
    try:
        import numpy as np, onnxruntime as ort
    except ImportError:
        return None
    quiet = ort.SessionOptions()
    quiet.log_severity_level = 3
    s = ort.InferenceSession(data, quiet, providers=["CPUExecutionProvider"])
    return s.run(None, {s.get_inputs()[0].name: np.random.default_rng(0).uniform(0, 1, (1, 3, size, size)).astype(np.float32)})


def family(shapes, size):
    """The same rules as recognise() in web/decode.js. Returns the family and how many kinds of thing it knows."""
    cells = sum((size // s) ** 2 for s in (8, 16, 32))
    if len(shapes) > 1:
        box = next((s for s in shapes if len(s) == 3 and s[2] == 4), None)
        say = next((s for s in shapes if box and s is not box and len(s) == 3 and s[1] == box[1]), None)
        if say:
            return "RF-DETR", say[2]
    s = shapes[0]
    if len(s) == 3:
        if s[1] == cells and s[2] > 5:
            return "YOLOX", s[2] - 5
        if s[2] == cells and s[1] > 4:
            return "YOLO", s[1] - 4
        if s[2] == 6 and s[1] <= 1000:
            return "YOLO, tidied", None
    sys.exit(f"The app does not know this kind of answer: {shapes}")


def save(book):
    LIST.write_text(json.dumps(book, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def store(data, ident):
    """Cuts the file into parts. The name holds a fingerprint of the contents, so no device keeps using old weights."""
    mark = hashlib.sha256(data).hexdigest()[:8]
    names = []
    for i in range(0, len(data), PART):
        names.append(f"{ident}-{mark}.{i // PART}.bin")
        (MODELS / names[-1]).write_bytes(data[i:i + PART])
    return names


def clear(old, new=()):
    for f in set(old) - set(new):
        (MODELS / f).unlink(missing_ok=True)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("file", nargs="?", help="the .onnx file")
    ap.add_argument("--name", help="what the app calls it")
    ap.add_argument("--id", help="short name; an existing one is replaced")
    ap.add_argument("--note", help="one line about it, shown under the list")
    ap.add_argument("--ship", help="which kinds count as ships, by number, such as 3,8. Usually found by itself")
    ap.add_argument("--start", action="store_true", help="the app opens with this model")
    ap.add_argument("--bits", type=int, choices=(8, 16, 32), default=8, help="8 gives the smallest download")
    ap.add_argument("--list", action="store_true")
    ap.add_argument("--remove", metavar="ID")
    a = ap.parse_args()
    book = json.loads(LIST.read_text(encoding="utf-8"))
    known = {m["id"]: m for m in book["models"]}

    if a.remove:
        if a.remove not in known:
            sys.exit(f"There is no model called {a.remove}. There are: {', '.join(known)}")
        if a.remove in (book["start"], book["startWithoutGraphics"]):
            sys.exit(f"The app opens with {a.remove}. Choose another in models.json first.")
        clear(known[a.remove]["files"])
        book["models"].remove(known[a.remove])
        save(book)
        return print(f"Removed {a.remove}")
    if a.list or not a.file:
        for m in book["models"]:
            print(f"{m['id']:10} {m['bytes'] / 1e6:5.0f} MB  {m['name']}{'  (opens first)' if m['id'] == book['start'] else ''}")
        return

    try:
        import onnx
    except ImportError:
        sys.exit("First run: pip install onnx onnxruntime")
    ident = a.id or re.sub(r"[^a-z0-9]+", "-", (a.name or Path(a.file).stem).lower()).strip("-")
    old = known.get(ident)
    raw = Path(a.file).read_bytes()
    try:
        model = onnx.load_from_string(raw)
    except Exception:
        sys.exit(f"{a.file} is not a working ONNX file. Export the model to ONNX first.")
    given = {i.name for i in model.graph.initializer}
    enter = next(i for i in model.graph.input if i.name not in given).type.tensor_type
    dims = [d.dim_value for d in enter.shape.dim]
    if enter.elem_type != onnx.TensorProto.FLOAT:
        sys.exit("Export the model with normal 32-bit input (no 'half' option).")
    if len(dims) != 4 or dims[1] not in (0, 3) or dims[2] != dims[3]:
        sys.exit(f"The app needs a model that takes one square colour picture. This one takes {dims}.")
    size = dims[3] or 640

    before = look(raw, size)
    shapes = [list(o.shape) for o in before] if before else [[d.dim_value for d in o.type.tensor_type.shape.dim] for o in model.graph.output]
    kind, kinds = family(shapes, size)
    said = next((p.value for p in model.metadata_props if p.key == "names"), "")
    names = {int(k): v for k, _, v in re.findall(r"(\d+): (['\"])(.*?)\2", said)}
    kinds = kinds or len(names) or 80
    ship = [int(x) for x in a.ship.split(",")] if a.ship else [k for k, v in names.items() if SHIPS.search(v)] or {1: [0], 80: [8], 90: [9], 91: [9]}.get(kinds)
    if not ship:
        sys.exit(f"This model knows {kinds} kinds of thing. Say which are ships with --ship. {names or ''}")

    data = shrink(model, a.bits).SerializeToString()
    after = look(data, size)
    if after:
        if any((x != x).any() for x in after) or [x.shape for x in after] != [x.shape for x in before]:
            sys.exit(f"Storing it in {a.bits} bits broke this model. Try --bits 16.")
        print("Checked: it runs, and the app knows how to read its answer. Now try it on a real video.")
    else:
        print("Not checked, because onnxruntime is not installed.")

    files = store(data, ident)
    entry = {"id": ident, "name": a.name or (old or {}).get("name") or ident, "note": a.note if a.note is not None else (old or {}).get("note", ""),
             "ship": ship, "bytes": len(data), "files": files}
    if old:
        if "weigh" in old:  # how the second check is weighed in; without it that check only names ships and boats
            entry["weigh"] = old["weigh"]
        clear(old["files"], files)
        book["models"][book["models"].index(old)] = entry
    else:
        book["models"].insert(0, entry)
    if a.start:
        book["start"] = ident
    save(book)
    print(f"{'Replaced' if old else 'Added'} {entry['name']}: {kind}, {size} pixels, {len(raw) / 1e6:.0f} MB made {len(data) / 1e6:.0f} MB."
          f"{' The app now opens with it.' if a.start else ''}")


if __name__ == "__main__":
    main()
