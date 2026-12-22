# Shipwatch

Finds ships in a camera, video or photo and raises alerts. Detection runs on the device and needs no internet.
This is a first test version. It can miss ships and raise false alerts, so a person must check every alert.

## Run on a Mac or PC

1. Install Python 3.9 or newer if it is missing.
2. Mac: right-click `Start Shipwatch.command` and choose Open. Windows: double-click `Start Shipwatch.bat`.
3. The app opens at http://localhost:8420. Keep the small black window open.

For automatic email, copy `email.example.json` to `email.json` and fill it in. Never commit `email.json`; it holds a password.

## Android

Every push to `main` builds an installable APK in the Actions tab, under "Android app". It is a debug build for testing.

## Alert levels

| Level | When |
| --- | --- |
| 1 | A ship is seen for 2 seconds |
| 2 | It fills 25% of the picture width, or looks 1.4 times wider than at first |
| 3 | It fills 50% of the width, or nobody answers within 2 minutes |

All values can be changed in Settings. The probability says how sure the model is, not how dangerous the ship is.

## Model comparison

Measured on PASCAL VOC 2007 test photos at a 40% threshold: 176 with boats, 500 without. Times are on a 2-core server processor.

| Model | Size | Boat photos found | False alerts | Time per look |
| --- | --- | --- | --- | --- |
| Fast (YOLOX-Tiny) | 20 MB | 88% | 0 of 500 | 0.09 s |
| Balanced (YOLOX-S) | 36 MB | 90% | 0 of 500 | 0.32 s |
| Best (YOLOX-M) | 101 MB | 95% | 1 of 500 | 0.73 s |

These are ordinary photos. Sea haze, night, thermal video and distant ships are untested. In a separate test with shrunken photos,
the Best model found 79% of boats 96 pixels wide in its 640-pixel view, 39% at 48 pixels and 21% at 32 pixels.

## Files

- `web/` the app. `tracker.js` holds the alert rules, `detector.js` the model code.
- `serve.py` runs it locally and sends email.
- `ground/detector.py` the same detector in Python, for the drone's network video later.
- `tests/` run with `npm test`.
