"""Decode replay timestamps and map YOLO detections onto calibrated table regions.

Camera readiness mode `detect` enables tabletop detections. A table region may set
`ready_class_id` to a distinct class in the configured model that positively marks
a cleared tabletop under that venue's calibration. It can set
`verified_empty_when_no_people` only where validation confirms that the usable
seating view and person detector reliably cover every seat. Without these
calibrations, a missed detection cannot establish readiness or a vacancy.
"""

from contextlib import contextmanager
from dataclasses import dataclass, replace
from itertools import count
from math import hypot

import cv2
import numpy as np
from PIL import Image
from ultralytics import YOLO

from .replay import Frame, TableReading, WorkerSettings, camera_mask


COCO_DISH_CLASSES = (39, 40, 41, 42, 43, 44, 45)  # Bottle, wine glass, cup, cutlery and bowl.


@contextmanager
def open_video(path):
    if not path.is_file():
        raise ValueError(f"Replay file does not exist: {path}")
    with path.open("rb") as file:
        if file.read(42).startswith(b"version https://git-lfs.github.com/spec/v1"):
            raise ValueError(f"Replay file is a Git LFS pointer: {path}. Use git lfs pull or --clip-root.")
    stream = cv2.VideoCapture(str(path))
    try:
        if not stream.isOpened():
            raise ValueError(f"Could not open replay file: {path}")
        yield decode_frames(stream)
    finally:
        stream.release()


def decode_frames(stream):
    for index in count():
        ok, bgr = stream.read()
        if not ok:
            return
        file_time_s = stream.get(cv2.CAP_PROP_POS_MSEC) / 1000
        yield Frame(index, file_time_s, Image.fromarray(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)))


@dataclass(frozen=True)
class Person:
    box: tuple[float, float, float, float]
    track_id: int | None
    confidence: float

    @property
    def bottom_center(self):
        left, _, right, bottom = self.box
        return (left + right) / 2, bottom


class SeatingRegion:
    def __init__(self, table, screen_mask, radius_fraction, max_sample_gap_s):
        self.polygon = np.array(table["region"]["seating_polygon"], dtype=np.int32)
        self.stationary_radius = radius_fraction * (self.polygon[:, 0].max() - self.polygon[:, 0].min())
        self.anchors = {}
        self.max_sample_gap_s = max_sample_gap_s
        self.verified_empty = table["region"].get("verified_empty_when_no_people") is True
        width, height = screen_mask.size
        mask = np.zeros((height, width), dtype=np.uint8)
        cv2.fillPoly(mask, [self.polygon], 1)
        self.area = int(mask.sum())
        self.integral = cv2.integral(mask)
        self.masked_area = int(np.count_nonzero(mask & (np.asarray(screen_mask) != 0)))

    def read(self, people, screen_mask, obstruction_fraction, source_s):
        if not self.area or self.masked_area / self.area > obstruction_fraction:
            return TableReading(seated=None, confidence=None, visible=False)
        self.anchors = {track: (anchor, last_seen) for track, (anchor, last_seen) in self.anchors.items()
                        if source_s - last_seen <= self.max_sample_gap_s}
        seated = {}
        moving = set()
        person_in_seating = False
        for person in people:
            point = person.bottom_center
            track = person.track_id
            if screen_mask.getpixel(tuple(int(x) for x in point)):
                continue
            if cv2.pointPolygonTest(self.polygon, point, False) < 0:
                if self.anchors.pop(track, None) is not None:
                    moving.add(track)
                continue
            person_in_seating = True
            if track is None:
                continue
            anchor, _ = self.anchors.get(track, (point, source_s))
            distance = hypot(point[0] - anchor[0], point[1] - anchor[1])
            if distance <= self.stationary_radius:
                self.anchors[track] = anchor, source_s
                seated[track] = person.confidence
            else:
                self.anchors[track] = point, source_s
                moving.add(track)

        for person in people:
            if person.track_id in seated:
                continue
            left, top, right, bottom = (int(value) for value in person.box)
            sums = self.integral
            overlap = int(sums[bottom + 1, right + 1]) - int(sums[top, right + 1]) \
                - int(sums[bottom + 1, left]) + int(sums[top, left])
            if overlap / self.area > obstruction_fraction:
                return TableReading(seated=None, confidence=None, visible=False)

        if not seated:
            empty = self.verified_empty and not person_in_seating
            return TableReading(seated=False if empty else None, confidence=None, moving_tracks=frozenset(moving))
        return TableReading(seated=True, confidence=max(seated.values()), seated_tracks=frozenset(seated),
                            moving_tracks=frozenset(moving))


class TabletopRegion:
    def __init__(self, table, screen_mask):
        region = table["region"]
        self.ready_class = region.get("ready_class_id")
        if self.ready_class is not None and (
            type(self.ready_class) is not int or self.ready_class <= 0 or self.ready_class in COCO_DISH_CLASSES
        ):
            raise ValueError("ready_class_id must identify a distinct positive readiness class")
        tabletop = np.zeros((screen_mask.height, screen_mask.width), dtype=np.uint8)
        cv2.fillPoly(tabletop, [np.array(region["tabletop_polygon"], dtype=np.int32)], 1)
        self.area = int(tabletop.sum())
        excluded = np.array(screen_mask)
        for polygon in region.get("fixed_items", []):
            cv2.fillPoly(excluded, [np.array(polygon, dtype=np.int32)], 255)
        self.view = (tabletop != 0) & (excluded == 0)

    def read(self, reading, people, objects, obstruction_fraction):
        view = self.view.copy()
        for person in people:
            left, top, right, bottom = (int(value) for value in person.box)
            view[top:bottom + 1, left:right + 1] = False
        if not reading.visible or not self.area or 1 - view.sum() / self.area > obstruction_fraction:
            return replace(reading, tabletop_visible=False)
        classes = {
            class_id for (left, top, right, bottom), class_id in objects
            if view[int((top + bottom) / 2), int((left + right) / 2)]
        }
        return replace(reading, dishes_detected=any(class_id in COCO_DISH_CLASSES for class_id in classes),
                       positive_readiness=self.ready_class in classes)


class YoloPeople:
    def __init__(self, venue, weights, device, confidence, stationary_fraction, obstruction_fraction,
                 *, max_sample_gap_s=WorkerSettings().max_sample_gap_s):
        camera = venue["camera"]
        self.mask = camera_mask(camera)
        monitored = [table for table in venue["tables"] if table["monitored"]]
        self.regions = {table["table_id"]: SeatingRegion(table, self.mask, stationary_fraction, max_sample_gap_s)
                        for table in monitored}
        self.tabletops = {
            table["table_id"]: TabletopRegion(table, self.mask)
            for table in monitored if camera["readiness_mode"] == "detect"
        }
        self.tabletop_classes = sorted(set(COCO_DISH_CLASSES).union(
            tabletop.ready_class for tabletop in self.tabletops.values() if tabletop.ready_class is not None
        ))
        self.model = YOLO(weights)
        self.device = device
        self.confidence = confidence
        self.obstruction_fraction = obstruction_fraction

    def __call__(self, frame, source_s):
        mask = self.mask.resize(frame.image.size, Image.Resampling.NEAREST)
        image = frame.image.copy()
        image.paste((0, 0, 0), mask=mask)
        bgr = cv2.cvtColor(np.asarray(image), cv2.COLOR_RGB2BGR)
        result = self.model.track(bgr, persist=True, tracker="bytetrack.yaml", classes=[0],
                                  conf=self.confidence, device=self.device, verbose=False)[0]
        boxes = result.boxes
        ids = boxes.id.int().tolist() if boxes.id is not None else [None] * len(boxes)
        people = [Person(coords, track, confidence) for coords, track, confidence in
                  zip(self.normalized_boxes(boxes, image.size), ids, boxes.conf.tolist(), strict=True)]
        readings = {table_id: region.read(people, self.mask, self.obstruction_fraction, source_s)
                    for table_id, region in self.regions.items()}
        if self.tabletops:
            # Keep tabletop detections out of ByteTrack's person association.
            objects = self.model.predict(bgr, classes=self.tabletop_classes, conf=self.confidence,
                                         device=self.device, verbose=False)[0].boxes
            detections = list(zip(self.normalized_boxes(objects, image.size), objects.cls.tolist(), strict=True))
            for table_id, tabletop in self.tabletops.items():
                readings[table_id] = tabletop.read(readings[table_id], people, detections, self.obstruction_fraction)
        return readings

    def normalized_boxes(self, boxes, size):
        width, height = self.mask.size
        scales = width / size[0], height / size[1]
        for coords in boxes.xyxy.tolist():
            yield tuple(max(0.0, min(value * scale, limit - 1.0))
                        for value, scale, limit in zip(coords, scales * 2, (width, height) * 2, strict=True))
