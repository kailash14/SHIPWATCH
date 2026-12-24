# Train the ship model on your own graphics card

Teaches the Best model boats seen from a drone, mainly in daylight, with a little night and thermal.

Needs Windows, an NVIDIA card with 4 GB or more, about 15 GB of free disk space, and internet for the first run.

1. Plug the laptop in. Close games and other heavy programs.
2. Double-click `Train on this computer.bat`. If Windows warns about it, choose More info, then Run anyway.
3. Leave it running. Setup and downloads come first, then about 8 hours of training.

You can close the window at any time. Double-click again and it carries on.
When it says Finished, the new model is `results/ship_m.onnx` and the scores are in `results/log.txt`.
To put it in the app, run `python tools/add_model.py training/results/ship_m.onnx --name "Drone 2" --start` from the main folder.

## Pictures used

| Set | Used for | Licence |
| --- | --- | --- |
| [SeaDronesSee v2](https://github.com/Ben93kie/SeaDronesSee) | Boats from drones, 5 to 260 m up | CC0 |
| [MOBDrone](https://universe.roboflow.com/mobdrone/mobdrone) | Boats from drones, 30 to 60 m up | CC BY 4.0 |
| [Shark detection and tracking](https://universe.roboflow.com/chloe-space/shark-detection-and-tracking-rrowa) | Surfers, swimmers and empty sea from above | CC BY 4.0 |
| [boats_detactions](https://universe.roboflow.com/haifa-university-c0rtf/boats_detactions) | Boats from straight above | CC BY 4.0 |
| [fishing boat](https://universe.roboflow.com/yolo-project/fishing-boat) | Fishing boats from the side | CC BY 4.0 |
| [COCO 2017](https://cocodataset.org) | Everyday boats, and photos without boats | Labels CC BY 4.0; photos under their own Flickr licences |
| [LVIS v1](https://www.lvisdataset.org) | Tells us which COCO photos show a buoy | Labels CC BY 4.0 |
| [MaCVi 2026 thermal](https://github.com/alemamm/macvi26-thermal-od) | Ships in real thermal video | CC BY 4.0, Gorczak et al., J. Phys. Conf. Ser. 3123, 012024 (2025) |

`pictures.json` lists the pictures and boxes taken from the four Roboflow sets. Some buoys are drawn by the program on empty water.
Three MOBDrone clips are kept out of training and used only for the scores.

`yolox/` holds the model code from YOLOX 0.3.0, Copyright Megvii Inc., Apache License 2.0, trimmed to what training needs.
