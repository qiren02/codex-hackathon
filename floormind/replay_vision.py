"""Decode file timestamps sequentially and read supported seated tracks from YOLO."""

from contextlib import contextmanager
from dataclasses import dataclass
from itertools import count
from math import hypot

import cv2
import numpy as np
from PIL import Image
from ultralytics import YOLO

from .replay import Frame, TableReading, camera_mask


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
    def __init__(self, table, size, radius_fraction):
        self.polygon = np.array(table["region"]["seating_polygon"], dtype=np.int32)
        self.stationary_radius = radius_fraction * (self.polygon[:, 0].max() - self.polygon[:, 0].min())
        self.anchors = {}
        width, height = size
        mask = np.zeros((height, width), dtype=np.uint8)
        cv2.fillPoly(mask, [self.polygon], 1)
        self.area = int(mask.sum())
        self.integral = cv2.integral(mask)

    def read(self, people, screen_mask, obstruction_fraction):
        previous = self.anchors
        self.anchors = {}
        seated = {}
        for person in people:
            point = person.bottom_center
            track = person.track_id
            if track is None or screen_mask.getpixel(tuple(int(x) for x in point)):
                continue
            if cv2.pointPolygonTest(self.polygon, point, False) < 0:
                continue
            anchor = previous.get(track, point)
            distance = hypot(point[0] - anchor[0], point[1] - anchor[1])
            if distance <= self.stationary_radius:
                self.anchors[track] = anchor
                seated[track] = person.confidence
            else:
                self.anchors[track] = point

        for person in people:
            if person.track_id in seated:
                continue
            left, top, right, bottom = (int(value) for value in person.box)
            sums = self.integral
            overlap = int(sums[bottom + 1, right + 1]) - int(sums[top, right + 1]) \
                - int(sums[bottom + 1, left]) + int(sums[top, left])
            if overlap / self.area > obstruction_fraction:
                return TableReading(seated=None, confidence=None, visible=False)

        # The selected camera has no calibrated complete roster. A missed person is ambiguous.
        if not seated:
            return TableReading(seated=None, confidence=None)
        return TableReading(seated=True, confidence=max(seated.values()), seated_tracks=frozenset(seated))


class YoloPeople:
    def __init__(self, venue, weights, device, confidence, stationary_fraction, obstruction_fraction):
        camera = venue["camera"]
        self.mask = camera_mask(camera)
        self.regions = {table["table_id"]: SeatingRegion(table, self.mask.size, stationary_fraction)
                        for table in venue["tables"] if table["monitored"]}
        self.model = YOLO(weights)
        self.device = device
        self.confidence = confidence
        self.obstruction_fraction = obstruction_fraction

    def __call__(self, frame, _source_s):
        mask = self.mask.resize(frame.image.size, Image.Resampling.NEAREST)
        image = frame.image.copy()
        image.paste((0, 0, 0), mask=mask)
        result = self.model.track(cv2.cvtColor(np.asarray(image), cv2.COLOR_RGB2BGR),
                                  persist=True, tracker="bytetrack.yaml", classes=[0],
                                  conf=self.confidence, device=self.device, verbose=False)[0]
        boxes = result.boxes
        if len(boxes) == 0:
            people = []
        else:
            ids = boxes.id.int().tolist() if boxes.id is not None else [None] * len(boxes)
            width, height = self.mask.size
            scales = width / image.width, height / image.height
            people = []
            for coords, track, confidence in zip(boxes.xyxy.tolist(), ids, boxes.conf.tolist(), strict=True):
                normalized = tuple(max(0.0, min(value * scale, limit - 1.0))
                                   for value, scale, limit in zip(coords, scales * 2, (width, height) * 2, strict=True))
                people.append(Person(normalized, track, confidence))
        return {table_id: region.read(people, self.mask, self.obstruction_fraction)
                for table_id, region in self.regions.items()}
