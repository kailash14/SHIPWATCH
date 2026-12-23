# Train the ship model on your own graphics card

Teaches the Best model boats seen from a drone, mainly in daylight, with a little night and thermal.

Needs Windows, an NVIDIA card with 4 GB or more, about 15 GB of free disk space, and internet for the first run.

1. Plug the laptop in. Close games and other heavy programs.
2. Double-click `Train on this computer.bat`. If Windows warns about it, choose More info, then Run anyway.
3. Leave it running. Setup and downloads come first, then about 6 hours of training.

You can close the window at any time. Double-click again and it carries on.
When it says Finished, the new model is `results/ship_m.onnx` and the scores are in `results/log.txt`.

## Pictures used

| Set | Used for | Licence |
| --- | --- | --- |
| [SeaDronesSee v2](https://github.com/Ben93kie/SeaDronesSee) | Boats from drones, 5 to 260 m up | CC0 |
| [COCO 2017](https://cocodataset.org) | Everyday boats, and photos without boats | Labels CC BY 4.0; photos under their own Flickr licences |
| [MaCVi 2026 thermal](https://github.com/alemamm/macvi26-thermal-od) | Ships in real thermal video | CC BY 4.0, Gorczak et al., J. Phys. Conf. Ser. 3123, 012024 (2025) |

`yolox/` holds the model code from YOLOX 0.3.0, Copyright Megvii Inc., Apache License 2.0, trimmed to what training needs.
