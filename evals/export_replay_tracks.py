"""Export anonymous, clip-local display tracks for the Xynese Twin."""

import argparse
import json
from pathlib import Path

import cv2
import numpy as np
from ultralytics import YOLO

from floormind.replay import camera_mask

ROOT = Path(__file__).resolve().parent.parent
SAMPLE_PERIOD_S = 0.2

# Tabletop centers in the annotated camera image anchor an approximate
# projection to shared venue positions. The box anchor approximates torso
# height because the camera often cannot see a seated guest's feet.
CAMERA_ANCHORS = ((302, 242), (604, 463), (617, 150), (857, 246))


def export_tracks(venue, replay, weights):
    camera = venue["camera"]
    room = venue["room"]
    world = [(table["position"]["x"] - room["width"] / 2,
              table["position"]["z"] - room["depth"] / 2) for table in venue["tables"]]
    projection = cv2.getPerspectiveTransform(np.float32(CAMERA_ANCHORS), np.float32(world))
    mask = np.asarray(camera_mask(camera))
    model = YOLO(weights)
    video = cv2.VideoCapture(str(ROOT / replay["clip"]))
    samples = []
    next_sample = 0.0
    try:
        if not video.isOpened():
            raise ValueError(f"Cannot open {replay['clip']}")
        while True:
            ok, frame = video.read()
            if not ok:
                break
            clip_s = video.get(cv2.CAP_PROP_POS_MSEC) / 1000
            cutoff = replay["usable_until_s"]
            if cutoff is not None and clip_s >= cutoff:
                break
            if clip_s < next_sample:
                continue
            next_sample += SAMPLE_PERIOD_S
            frame = cv2.resize(frame, (camera["frame_width"], camera["frame_height"]))
            frame[mask > 0] = 0
            boxes = model.track(frame, persist=True, tracker="bytetrack.yaml", classes=[0],
                                conf=0.28, device="cpu", verbose=False)[0].boxes
            people = []
            if boxes.id is not None:
                for track_id, (left, top, right, bottom) in zip(
                        boxes.id.int().tolist(), boxes.xyxy.tolist(), strict=True):
                    anchor = np.float32([[[(left + right) / 2, top + (bottom - top) * 0.77]]])
                    x, z = cv2.perspectiveTransform(anchor, projection)[0][0]
                    if abs(x) <= room["width"] / 2 and abs(z) <= room["depth"] / 2:
                        people.append([track_id, round(float(x), 2), round(float(z), 2)])
            samples.append([round(clip_s, 3), people])
    finally:
        video.release()

    counts = {}
    for _, people in samples:
        for track_id, *_ in people:
            counts[track_id] = counts.get(track_id, 0) + 1
    return [[clip_s, [person for person in people if counts[person[0]] >= 3]] for clip_s, people in samples]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--weights", required=True)
    parser.add_argument("--output", type=Path, default=ROOT / "src" / "xynese-replay-tracks.json")
    args = parser.parse_args()
    venue = json.loads((ROOT / "venues" / "venue_xynese.json").read_text())
    result = {}
    for replay in venue["camera"]["replays"]:
        samples = export_tracks(venue, replay, args.weights)
        result[replay["replay_id"]] = samples
        print(f"{replay['replay_id']}: {len(samples)} samples, peak {max(len(people) for _, people in samples)} tracks", flush=True)
    args.output.write_text("{\n" + ",\n".join(
        f"  {json.dumps(replay_id)}: [\n" + ",\n".join(
            f"    {json.dumps(sample, separators=(',', ':'))}" for sample in samples
        ) + "\n  ]" for replay_id, samples in result.items()
    ) + "\n}\n")


if __name__ == "__main__":
    main()
