# Shipwatch

Watches a sea video, camera or photo. Every ship and boat gets a box on screen, and a voice says "Ship detected" or "Boat detected".
Everything runs on the device, with no internet. This is a proof of concept: it can miss ships and raise false alerts, so a person must check every alert.

## Run on a Mac or PC

1. Install Python 3.9 or newer if it is missing.
2. Mac: right-click `Start Shipwatch.command` and choose Open. Windows: double-click `Start Shipwatch.bat`.
3. The app opens at http://localhost:8420. Keep the small black window open.
4. Press **Open photo or video** and pick a sea video. Works in Chrome or Edge.

The line under the video shows the speed. It should say "graphics chip". On a Windows laptop with two graphics chips, choose the strong one in
Settings > System > Display > Graphics: add Chrome or Edge, then set it to High performance.

For automatic email, copy `email.example.json` to `email.json` and fill it in. Never commit `email.json`; it holds a password.

## Android

Every push to `main` builds an installable APK in the Actions tab, under "Android app". It is a debug build for testing.

## Alert levels

| Level | When |
| --- | --- |
| 1 | A ship or boat is seen for 1 second |
| 2 | It fills 25% of the picture width, or looks 1.4 times wider than at first |
| 3 | It fills 50% of the width, or nobody answers in time (off unless you set a time) |

All values can be changed in Settings. The probability says how sure the model is, not how dangerous the ship is.

## Model comparison

PASCAL VOC 2007 test photos at a 40% threshold: 172 with boats, 60 to 150 without. Night and thermal are simulated from the same photos. Times are on a 2-core server processor.

| Model | Size | Day | Night | Tilted 20 degrees | Time per look |
| --- | --- | --- | --- | --- | --- |
| Fast (YOLOX-Tiny) | 20 MB | 89% | 20% | 58% | 0.09 s |
| Balanced (YOLOX-S) | 36 MB | 91% | 43% | 74% | 0.2 s |
| Best (YOLOX-M) | 101 MB | 95% | 67% | 85% | 0.5 s |
| YOLO26x, for reference, not included | 223 MB | 95% | 74% | 94% | 1.4 s |

"Look for small, distant ships" also scans six zoomed-in windows. On a real drone video it raised the Best model from 8 to 14 boats in the first frame.
Boats seen from above and behind are still often missed.

Ship or boat is decided by a second small model (EfficientNet-B0). On 83 test crops labelled by eye it named 11 of 12 ships and 69 of 71 boats correctly.

## Files

- `web/` the app. `tracker.js` holds the alert rules, `detector.js` the model code.
- `serve.py` runs it locally and sends email.
- `ground/detector.py` the same detector in Python, for the drone's network video later.
- `tests/` run with `npm test`.
