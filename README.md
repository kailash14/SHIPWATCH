# Shipwatch

Open a sea video or photo, or use a camera. Every ship and boat gets a box on screen and is listed as a capture, and a voice says "Ship detected", "Boat detected", or "Vessel detected" when it is unsure.
Everything runs on the device, with no internet. This is a proof of concept: it can miss ships and raise false alerts, so a person must check every alert.

## Run on a Mac or PC

Get the files: green **Code** button, **Download ZIP**, then extract it.

1. Install Python 3.9 or newer if it is missing.
2. Mac: right-click `Start Shipwatch.command` and choose Open. Windows: double-click `Start Shipwatch.bat`.
3. The app opens at http://localhost:8420. Keep the small black window open.
4. Press **Open photo or video** and pick a sea video, or press **Try the sample clip**. Works in Chrome or Edge.

The line under the video shows the speed. It should say "graphics chip". Without one the first play is slowed down so that nothing is skipped; **Play again** runs at full speed, with the same boxes.
If a drone video does not open, it is probably HEVC (H.265). Convert it to MP4 with H.264, for example with HandBrake.
 On a Windows laptop with two graphics chips, choose the strong one in
Settings > System > Display > Graphics: add Chrome or Edge, then set it to High performance.

For automatic email, copy `email.example.json` to `email.json` and fill it in. Never commit `email.json`; it holds a password.

## Share a demo link

GitHub serves the app at https://kailash14.github.io/SHIPWATCH/ for a computer browser (Chrome or Edge). This is a desktop tool; there is no phone app. Anyone with the link can open it; videos they open stay on their own device.
Turn it on once: repository **Settings > Pages > Source > GitHub Actions**, then **Actions > Demo page > Run workflow**. After that, every push to `main` updates it.

## Install as an app (works offline)

Open the link once with internet, then install it: in Chrome or Edge press the install icon in the address bar (on a phone, "Add to Home screen"). After that it opens from its own icon and **works with no internet** — the page and the model are kept on the device. Load each model you want offline once while connected, so it is saved. A machine that has never opened the app online still needs that first connection.

For a fully offline machine that never goes online, use the downloaded copy with `serve.py` instead (see above).

## Always on (control room)

The app is built to run by itself, 24 hours a day, with nobody choosing settings:

- It picks the **best model** on its own — the Sea model where there is a graphics chip, and a lighter one (Drone, or Fast on a phone) where there is not.
- **All checks always run:** the whole picture, the six zoomed-in windows for small, distant ships, the second check, and the faint-ship rule. The sideways and tilted looks are never used (they raised false alarms in testing without finding much more).
- There are **no detection switches** on screen. The only controls are: open a file, camera, pause, stop, test the voice, the siren on or off, and the email lists (under **Site set-up**).
- It keeps the screen awake, reconnects a lost camera by itself, and restarts after an error without a click.

### The engineer's settings

Fixed values live in **`web/settings.json`**, read at start and never shown on screen. If the file is missing or broken, the same values built into the code are used.

| Key | Meaning | Default |
| --- | --- | --- |
| `level` | score needed for the Sea model, after its second check | 0.40 |
| `fallbackLevel` | score needed for the fallback models (no second check) | 0.30 |
| `faintSec` | a faint ship must keep showing up for this long | 4 |
| `confirmSec` | a ship is seen this long before anyone is told | 1 |
| `ackSec` | escalate if nobody answers in this time; 0 is off | 0 |
| `nearPct` / `veryNearPct` | level 2 / level 3 at this % of the picture width | 25 / 50 |
| `looksPerSecondNeeded` | below this, on live video, it warns the computer is too slow | 2 |

### The status line

One line, always visible, tells the operator the truth about the computer:

- **"Watching. All checks on."** — graphics chip, keeping up.
- **"This computer is too slow for all checks. Ships may be missed."** — graphics chip, but under `looksPerSecondNeeded` for 30 seconds on live video. Every check still runs.
- **"Reduced mode: no graphics chip. Small and distant ships may be missed."** — no graphics chip; the lighter model is used. If the graphics chip fails while running, it drops to this, sounds the alarm once, and tries the chip again every 60 seconds.

A model is still added or replaced with `python tools/add_model.py <file.onnx>` (`--list`, `--remove`, `--id` to replace weights); `web/models/models.json` holds the list and which model opens first. It can read YOLOX, YOLOv8–v12, YOLOv10, YOLO26 and RF-DETR files. This is a proof of concept: it can miss ships and raise false alarms, so a person must check every alert.

## Alert levels

| Level | When |
| --- | --- |
| 1 | A ship or boat is seen for 1 second, or a faint one stays for about 4 seconds |
| 2 | It fills 25% of the picture width, or looks 1.4 times wider than at first |
| 3 | It fills 50% of the width, or nobody answers in time (off unless `ackSec` is set) |

These are the `settings.json` values above, set by the engineer, not on screen. The probability says how sure the model is, not how dangerous the ship is.

## Model comparison

Measured before the weights were stored in 8 bits to halve the download. On 60 sea pictures each stored model then gave the same yes or no as before, except one picture for the drone model.

PASCAL VOC 2007 test photos at a 40% threshold: 172 with boats, 60 to 150 without. Night and thermal are simulated from the same photos. Times are on a 2-core server processor.

| Model | Size | Day | Night | Tilted 20 degrees | Time per look |
| --- | --- | --- | --- | --- | --- |
| Fast (YOLOX-Tiny) | 5 MB | 89% | 20% | 58% | 0.09 s |
| Balanced (YOLOX-S) | 9 MB | 91% | 43% | 74% | 0.2 s |
| Best for side views (YOLOX-M), "Side views" below | 26 MB | 95% | 67% | 85% | 0.5 s |
| YOLO26x, for reference, not included | 223 MB | 95% | 74% | 94% | 1.4 s |

At the app's 30% setting the Side views model finds 96.5% of the daylight photos (166 of 172) with no false alerts in 150. Of the six it misses, one is a boat at sea;
the rest are boats on land, in a museum or behind a car windscreen.

The app also scans six zoomed-in windows to find small, distant ships. On a real drone video it raised the Side views model from 8 to 14 boats in the first frame.
Boats seen from above and behind are still often missed.

## Best model (Sea v2, 26 December 2026)

The app opens with "Best": our Sea model, version 2. It is RF-DETR Medium taught on about 32,700 daylight pictures of ships, boats, buoys, swimmers, whales, rocks and empty sea.
A second check (DINOv2 and EfficientNet-B0 with a small layer of our own) then looks at each box. It names ships and boats, and lowers the score of buoys, swimmers and rocks. Nothing is announced before that check.

Whole video clips, first 6 seconds, 2 looks a second, 30% setting with "Keep checking faint ones" on, no zoomed-in windows. Before: the first Sea with the older second check. None of these clips was used for training.

| Test | Before | Sea v2 |
| --- | --- | --- |
| Test set 1: ship and boat clips announced | 871 of 882 | 879 of 882 |
| Test set 1: false alarms in clips with no vessel | 41 of 284 | 56 of 284 |
| Test set 2: false alarms in clips with no vessel | 64 of 608 | 32 of 608 |
| New footage, 796 clips: ship and boat clips missed | 19 of 507 | 15 of 507 |
| New footage, 796 clips: false alarms | 35 of 280 | 38 of 280 |

On all 1,772 new clips Sea v2 announced 1,090 of 1,115 vessel clips, with 87 false alarms in 642. At 40% with faint ones off it was 1,084 and 66.
It still misses some tiny or distant boats and kayaks, and calls some surfers, whales, rocks, cars and houses boats.
Without a graphics chip it needs several seconds a look, so the app then opens with Drone.

## Drone model

"Drone" is half YOLOX-M and half our own training on drone pictures. Scores at 30%, with the zoomed-in windows:

| Test | Side views | Drone |
| --- | --- | --- |
| Boats boxed at each look, 2 drone clips kept out of training | 51% | 91% |
| 50-picture boat test, boats found | 31 of 56 | 52 of 56 |
| 50-picture boat test, false alarms in pictures with no boat | 8 of 18 | 13 of 18 |
| 50-picture ship test, big ships found | 61 of 66 | 58 of 66 |
| 50-picture ship test, false alarms in pictures with no ship | 0 of 10 | 4 of 10 |

It flags most buoys, and some rocks, as boats. "Keep checking faint ones" raised 91% to 94% but doubled the false announcements in clips with no boat at sea, from 3 to 6.

On the sample clip, on a 4-core computer with no graphics chip, the app drew a box on about 150 of 195 labelled boats, with 2 or 3 boxes on something else.

Ship or boat is decided by the second look. On 600 separate crops it named 474 correctly; the older one named 435.

## Files

- `web/` the app. `app.js` is the page, `tracker.js` the alert rules, `detector.js` runs the models in the background (`worker.js`, `engine.js`), `decode.js` reads their answers.
- `tools/add_model.py` adds or replaces a model.
- `serve.py` runs it locally and sends email.
- `ground/detector.py` the same detector in Python, for the drone's network video later.
- `training/` teaches the model on your own graphics card. See its README.
- `tests/` run with `npm test`.
