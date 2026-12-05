"""Stabilize TableReadings and publish session-bound replay observations."""

import argparse
import math
import os
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from hashlib import blake2b
from itertools import chain
from pathlib import Path
from uuid import uuid4

import httpx
from PIL import Image, ImageDraw

from .evidence import SOURCE_ACTORS
from .perception import WORKER_HEARTBEAT_TIMEOUT_S


ROOT = Path(__file__).resolve().parent.parent


@dataclass(frozen=True)
class WorkerSettings:
    seating_hold_s: float = 5.0
    vacancy_hold_s: float = 10.0
    readiness_hold_s: float = 5.0
    cue_confirm_s: float = 1.0
    refresh_s: float = 5.0
    sample_hz: float = 2.0
    cue_sample_hz: float = 4.0
    max_sample_gap_s: float = 1.25
    heartbeat_s: float = 1.0
    playback_speed: float = 1.0


@dataclass(frozen=True)
class Frame:
    index: int
    file_time_s: float
    image: Image.Image


@dataclass(frozen=True)
class TableReading:
    """Positive seated evidence, a verified absence, or an uncertain reading (None)."""

    seated: bool | None
    confidence: float | None
    visible: bool = True
    complete_departure: bool = False
    seated_tracks: frozenset[int] | None = None
    moving_tracks: frozenset[int] = frozenset()
    tabletop_visible: bool | None = True
    dishes_detected: bool = False
    positive_readiness: bool = False


class TableStabilizer:
    """Hold per-table facts and a departure cue independently in source time."""

    def __init__(self, settings, readiness_mode="off"):
        self.settings = settings
        self.readiness_mode = readiness_mode
        self.occupancy = "unknown"
        self.readiness = "unknown"
        self.reason = None
        self.readiness_since = None
        self.seated_tracks = {}
        self.empty_since = None
        self.departure_since = None
        self.last_reading = None
        self.last_published = None
        self.blocked = False
        self.cue_active = False

    @property
    def watching_departure(self):
        return self.occupancy == "occupied"

    def sample(self, source_s, reading, seen_at):
        updates = []
        if self.last_reading is not None:
            if source_s <= self.last_reading:
                return updates
            if source_s - self.last_reading > self.settings.max_sample_gap_s:
                self.seated_tracks.clear()
                self.empty_since = None
                self.departure_since = None
                self.occupancy = "unknown"
                self.readiness_since = None
        self.last_reading = source_s
        for track in reading.moving_tracks:
            self.seated_tracks.pop(track, None)

        if not reading.visible:
            self.seated_tracks.clear()
            self.empty_since = None
            self.departure_since = None
            self.readiness_since = None
            if self.cue_active:
                updates.append(self.invalidate("view_blocked"))
            if not self.blocked:
                updates.append(self.fact("unknown", "view_blocked", source_s, reading))
            self.blocked = True
            return updates
        self.blocked = False

        tabletop_blocked = reading.tabletop_visible is False
        if tabletop_blocked and self.cue_active:
            updates.append(self.invalidate("view_blocked"))

        if reading.seated is True:
            self.empty_since = None
            self.departure_since = None
            self.readiness_since = None
            if self.cue_active:
                updates.append(self.invalidate("guest_returned"))
            if self.seated_hold_met(source_s, reading):
                updates.extend(self.confident_fact("occupied", "seated_person_5s", source_s, reading, readiness=None))
            else:
                updates.extend(self.withdraw_unconfirmed_readiness(source_s, reading))
            return updates

        if reading.seated is not False:
            self.empty_since = None
            self.departure_since = None
            self.readiness_since = None
            updates.extend(self.withdraw_unconfirmed_readiness(source_s, reading))
            return updates

        self.seated_tracks.clear()
        if self.empty_since is None:
            self.empty_since = source_s
        if self.occupancy == "occupied" and reading.complete_departure and not (self.cue_active or tabletop_blocked):
            if self.departure_since is None:
                self.departure_since = source_s, seen_at
            departure_s, departure_at = self.departure_since
            if source_s - departure_s >= self.settings.cue_confirm_s:
                started_at = departure_at.isoformat().replace("+00:00", "Z")
                updates.append({"kind": "likely_departure", "cue_started_at": started_at,
                                "visibility": "usable", "confidence": reading.confidence,
                                "detections": {"complete_departure": True, "seated_remaining": 0}})
                self.cue_active = True
        else:
            self.departure_since = None
        empty_for = source_s - self.empty_since
        readiness, reason = self.vacant_readiness(source_s, reading)
        if self.occupancy == "vacant" or empty_for >= self.settings.vacancy_hold_s:
            updates.extend(self.confident_fact("vacant", reason, source_s, reading, readiness=readiness))
        return updates

    def vacant_readiness(self, source_s, reading):
        if reading.tabletop_visible is False:
            self.readiness_since = None
            return "unknown", "tabletop_blocked"
        if self.readiness_mode != "detect":
            return "unknown", "readiness_not_assessed"
        if reading.tabletop_visible is None or not (reading.dishes_detected or reading.positive_readiness):
            self.readiness_since = None
            return "unknown", "dishes_unsure"
        candidate = ("needs_clearing", "dishes_detected") if reading.dishes_detected else ("ready", "tabletop_clear")
        if self.readiness_since is None or self.readiness_since[0] != candidate:
            self.readiness_since = candidate, source_s
        if source_s - self.readiness_since[1] >= self.settings.readiness_hold_s:
            return candidate
        return "unknown", "dishes_unsure"

    def withdraw_unconfirmed_readiness(self, source_s, reading):
        if self.occupancy != "vacant" or self.readiness == "unknown":
            return []
        reason = "tabletop_blocked" if reading.tabletop_visible is False else "dishes_unsure"
        return [self.fact("unknown", reason, source_s, reading)]

    def seated_hold_met(self, source_s, reading):
        # Controlled and calibrated readers can supply seated evidence without explicit track IDs.
        if reading.seated_tracks is None and self.occupancy == "occupied":
            return True
        self.seated_tracks = {track: times for track, times in self.seated_tracks.items()
                              if source_s - times[1] <= self.settings.max_sample_gap_s}
        tracks = reading.seated_tracks if reading.seated_tracks is not None else {-1}
        for track in tracks:
            start_s, _ = self.seated_tracks.get(track, (source_s, source_s))
            self.seated_tracks[track] = start_s, source_s
        return any(source_s - self.seated_tracks[track][0] >= self.settings.seating_hold_s for track in tracks)

    def invalidate(self, reason):
        self.cue_active = False
        return {"kind": "likely_departure_invalidated", "reason": reason}

    def confident_fact(self, occupancy, reason, source_s, reading, *, readiness):
        if ((self.occupancy, self.readiness, self.reason) != (occupancy, readiness, reason)
                or source_s - self.last_published >= self.settings.refresh_s):
            return [self.fact(occupancy, reason, source_s, reading, readiness=readiness)]
        return []

    def fact(self, occupancy, reason, source_s, reading, *, readiness="unknown"):
        self.occupancy = occupancy
        self.readiness = readiness
        self.reason = reason
        self.last_published = source_s
        detections = {"seated_evidence": reading.seated}
        if self.readiness_mode == "detect":
            detections.update(tabletop_visible=reading.tabletop_visible, dishes_detected=reading.dishes_detected,
                              positive_readiness=reading.positive_readiness)
        return {
            "kind": "table_observation", "occupancy": occupancy,
            "occupant_count": 0 if occupancy == "vacant" else None,
            "readiness": readiness,
            "reason": reason, "confidence": reading.confidence,
            "detections": detections,
        }


class PerceptionWorker:
    """Publish readings and their matched images through the shared HTTP API."""

    def __init__(self, client, session_id, venue, segment_id, evidence_root, settings, *, source_kind="camera_real"):
        self.client = client
        self.session_id = session_id
        self.segment_id = segment_id
        camera = venue["camera"]
        self.camera_id = camera["camera_id"]
        self.camera_size = camera["frame_width"], camera["frame_height"]
        self.root = Path(evidence_root)
        self.directory = self.root / session_id
        self.source_kind = source_kind
        self.actor, self.provenance = SOURCE_ACTORS[source_kind]
        self.settings = settings
        self.tables = {table["table_id"]: table for table in venue["tables"] if table["monitored"]}
        self.readiness_mode = camera["readiness_mode"]
        self.reset_tables()

    def reset_tables(self):
        self.stabilizers = {table_id: TableStabilizer(self.settings, self.readiness_mode) for table_id in self.tables}
        self.cues = {}

    @property
    def sample_hz(self):
        if any(stabilizer.watching_departure for stabilizer in self.stabilizers.values()):
            return self.settings.cue_sample_hz
        return self.settings.sample_hz

    def heartbeat(self, frame, source_s, playback, *, frame_hash=None):
        self.post("/observations", {"kind": "heartbeat", "segment_id": self.segment_id,
                                   "frame_index": frame.index, "video_time_s": source_s,
                                   "playback": playback, "playback_speed": self.settings.playback_speed,
                                   "frame_hash": frame_hash})

    def observe(self, frame, source_s, readings, *, seen_at: datetime, frame_read_at=None, detected_at=None):
        timings = {
            key: at.isoformat().replace("+00:00", "Z") for key, at in (
                ("frame_read_at", frame_read_at), ("detection_completed_at", detected_at),
            ) if at is not None
        }
        for table_id, stabilizer in self.stabilizers.items():
            reading = readings.get(table_id, TableReading(seated=None, confidence=None, visible=False))
            updates = stabilizer.sample(source_s, reading, seen_at)
            if not updates:
                continue
            binding = {"table_id": table_id, "camera_id": self.camera_id, "segment_id": self.segment_id,
                       "frame_index": frame.index, "video_time_s": source_s}
            evidence_id = self.register_evidence(frame, binding)
            for update in updates:
                observation_id = f"obs_{uuid4().hex}"
                kind = update["kind"]
                if kind == "likely_departure":
                    self.cues[table_id] = observation_id
                    created_at = detected_at or seen_at
                    update["timings"] = {**timings, "cue_created_at": created_at.isoformat().replace("+00:00", "Z")}
                elif kind == "likely_departure_invalidated":
                    update["invalidates_observation_id"] = self.cues.pop(table_id)
                self.post("/observations", {**binding, "timings": timings, **update, "evidence_id": evidence_id,
                                            "observation_id": observation_id})

    def register_evidence(self, frame, binding):
        evidence_id = f"evd_{uuid4().hex[:16]}"
        self.directory.mkdir(parents=True, exist_ok=True)
        frame_path = self.directory / f"frame_{frame.index}.jpg"
        crop_path = self.directory / f"{evidence_id}_crop.jpg"
        if not frame_path.exists():
            frame.image.save(frame_path, quality=90)
        region = self.tables[binding["table_id"]]["region"]
        x, y = zip(*region["seating_polygon"], *region["tabletop_polygon"], strict=True)
        camera_width, camera_height = self.camera_size
        x_scale, y_scale = frame.image.width / camera_width, frame.image.height / camera_height
        box = (int(min(x) * x_scale), int(min(y) * y_scale),
               math.ceil((max(x) + 1) * x_scale), math.ceil((max(y) + 1) * y_scale))
        frame.image.crop(box).save(crop_path, quality=90)
        self.post("/evidence", {**binding, "evidence_id": evidence_id, "source_kind": self.source_kind,
                                "files": {"frame": str(frame_path.relative_to(self.root)),
                                          "crop": str(crop_path.relative_to(self.root))}})
        return evidence_id

    def post(self, path, body):
        response = self.client.post(path, json={**body, "command_id": f"cmd_{uuid4().hex}",
                                                "session_id": self.session_id, "actor": self.actor,
                                                "provenance": self.provenance})
        response.raise_for_status()


@dataclass(frozen=True)
class ReplayRun:
    session_id: str
    last_frame_index: int
    duration_s: float


def camera_mask(camera):
    """Mask on-screen overlays at the venue's annotated resolution."""
    mask = Image.new("L", (camera["frame_width"], camera["frame_height"]))
    draw = ImageDraw.Draw(mask)
    for polygon in camera["ignore_polygons"]:
        draw.polygon([tuple(point) for point in polygon], fill=255)
    return mask


def run_replay(client, venue, replay, frames, read_tables, evidence_root, settings,
               *, session_id=None, on_attached=None, monotonic=time.monotonic, sleep=time.sleep,
               clock=lambda: datetime.now(timezone.utc)):
    """Consume one sequential stream at corrected source speed in a fresh session."""
    frames = iter(frames)
    first = next(frames, None)
    first_read_at = clock()
    cutoff = replay["usable_until_s"]
    if first is None or (cutoff is not None and first.file_time_s >= cutoff):
        raise ValueError("Replay has no usable video frames")
    if session_id is None:
        response = client.post("/sessions", json={"command_id": f"cmd_{uuid4().hex}", "venue_id": venue["venue_id"],
                                                  "mode": "replay", "replay_id": replay["replay_id"],
                                                  "label": replay["replay_id"], "initial_dispatch_hold": True})
        response.raise_for_status()
        session_id = response.json()["session_id"]
    else:
        response = client.get("/state")
        response.raise_for_status()
        state = response.json()
        if (state["session_id"], state["venue_id"], state["replay_id"]) != (
                session_id, venue["venue_id"], replay["replay_id"]):
            raise ValueError("Replay session is no longer active")
        if on_attached:
            on_attached()
    worker = PerceptionWorker(client, session_id, venue, replay["segment_id"], evidence_root, settings)
    scale = replay["time_scale"]
    speed = settings.playback_speed
    mask_size = (320, 180)
    mask = camera_mask(venue["camera"]).resize(mask_size, Image.Resampling.NEAREST)
    seen = set()
    started = last_heartbeat_at = monotonic()
    next_sample = next_heartbeat = 0.0
    last_file_s = None
    last_period_s = 0.0
    last_unique = None
    last_heartbeat_index = None
    reached_cutoff = False

    def wait_for(source_s):
        delay = started + source_s / speed - monotonic()
        if delay > 0:
            sleep(delay)

    for frame in chain((first,), frames):
        frame_read_at = first_read_at if frame is first else clock()
        file_s = frame.file_time_s
        if not math.isfinite(file_s) or file_s < 0:
            raise ValueError("Invalid replay presentation timestamp")
        if cutoff is not None and file_s >= cutoff:
            reached_cutoff = True
            break
        if last_file_s is not None:
            if file_s < last_file_s:
                break
            if file_s == last_file_s:
                continue
            last_period_s = file_s - last_file_s
        last_file_s = file_s
        source_s = round(file_s * scale, 9)
        thumbnail = frame.image.resize(mask_size, Image.Resampling.NEAREST)
        thumbnail.paste((0, 0, 0), mask=mask)
        fingerprint = blake2b(thumbnail.tobytes(), digest_size=16).hexdigest()
        fresh = fingerprint not in seen
        if fresh:
            seen.add(fingerprint)
            last_unique = frame, source_s, fingerprint

        sample_due = fresh and source_s >= next_sample
        if source_s >= next_heartbeat or sample_due:
            wait_for(source_s)
        recovering = monotonic() - last_heartbeat_at >= WORKER_HEARTBEAT_TIMEOUT_S
        if recovering:
            worker.reset_tables()
        if source_s >= next_heartbeat or recovering:
            latest_frame, latest_s, latest_hash = last_unique
            last_heartbeat_at = monotonic()
            worker.heartbeat(latest_frame, latest_s, "playing", frame_hash=latest_hash)
            last_heartbeat_index = latest_frame.index
            next_heartbeat = source_s + settings.heartbeat_s * speed
        if sample_due:
            seen_at = clock()
            readings = read_tables(frame, source_s)
            # Discard a reading completed after the heartbeat lapsed. The next
            # frame restores liveness and starts a fresh observation history.
            if monotonic() - last_heartbeat_at >= WORKER_HEARTBEAT_TIMEOUT_S:
                continue
            try:
                worker.observe(frame, source_s, readings, seen_at=seen_at,
                               frame_read_at=frame_read_at, detected_at=clock())
            except httpx.HTTPStatusError as error:
                if error.response.status_code != 422 or error.response.json().get("reasons") != ["worker_down"]:
                    raise
                last_heartbeat_at = -math.inf
                continue
            period_s = 1 / worker.sample_hz
            next_sample = max(next_sample + period_s, source_s + period_s / 2)

    final_frame, final_source_s, final_hash = last_unique
    if final_frame.index != last_heartbeat_index:
        wait_for(final_source_s)
        worker.heartbeat(final_frame, final_source_s, "playing", frame_hash=final_hash)
    end_file_s = cutoff if reached_cutoff else last_file_s + last_period_s
    duration_s = round(end_file_s * scale, 9)
    wait_for(duration_s)
    worker.heartbeat(final_frame, final_source_s, "ended", frame_hash=final_hash)
    return ReplayRun(session_id, final_frame.index, duration_s)


def main():
    defaults = WorkerSettings()
    parser = argparse.ArgumentParser(description="Run one local FloorMind replay in a new session.")
    parser.add_argument("replay_id", help="Select xynese_202812 (R1) or xynese_202702 (R1b)")
    parser.add_argument("--venue", default="venue_xynese")
    parser.add_argument("--base-url", default="http://127.0.0.1:8000")
    parser.add_argument("--session-id", help=argparse.SUPPRESS)
    parser.add_argument("--ready-fd", type=int, help=argparse.SUPPRESS)
    parser.add_argument("--demo-control-fd", type=int, help=argparse.SUPPRESS)
    parser.add_argument("--clip-root", type=Path, default=ROOT, help="Root for paths in the venue layout")
    parser.add_argument("--evidence-root", type=Path,
                        default=os.environ.get("FLOORMIND_EVIDENCE_ROOT", ROOT / ".floormind" / "evidence"))
    parser.add_argument("--weights", default="yolo26s.pt", help="YOLO model name or local .pt path")
    parser.add_argument("--device", default="cpu", help="Inference device, such as cpu or mps")
    parser.add_argument("--confidence", type=float, default=0.25)
    parser.add_argument("--stationary-fraction", type=float, default=0.15)
    parser.add_argument("--obstruction-fraction", type=float, help="Override the venue’s seating obstruction threshold")
    for name, value in vars(defaults).items():
        parser.add_argument(f"--{name.replace('_', '-')}", type=float, default=value)
    args = parser.parse_args()
    settings = WorkerSettings(**{name: getattr(args, name) for name in vars(defaults)})
    if any(not math.isfinite(value) or value <= 0 for value in vars(settings).values()):
        parser.error("Timing settings must be finite and positive")
    if settings.cue_confirm_s >= settings.vacancy_hold_s:
        parser.error("--cue-confirm-s must be shorter than --vacancy-hold-s")
    thresholds = (args.confidence, args.stationary_fraction, args.obstruction_fraction)
    if any(value is not None and not 0 < value <= 1 for value in thresholds):
        parser.error("Detection thresholds must be greater than zero and at most one")

    try:
        from .replay_vision import YoloPeople, open_video
    except ImportError as error:
        parser.exit(1, f"Install the replay dependencies from requirements-vision.txt: {error}\n")

    try:
        token = os.environ.get("FLOORMIND_WORKER_TOKEN", "") if args.demo_control_fd is not None else ""
        headers = {"X-FloorMind-Worker": token} if token else None
        with httpx.Client(base_url=args.base_url, headers=headers) as client:
            if args.demo_control_fd is not None:
                client.get("/demo/replay/worker").raise_for_status()
            response = client.get(f"/venues/{args.venue}")
            response.raise_for_status()
            venue = response.json()
            replay = next((item for item in venue["camera"]["replays"] if item["replay_id"] == args.replay_id), None)
            if replay is None:
                parser.error(f"{args.venue} has no replay named {args.replay_id}")
            with open_video(args.clip_root / replay["clip"]) as frames:
                obstruction_fraction = args.obstruction_fraction or venue["camera"].get("obstruction_fraction", 0.40)
                readings = YoloPeople(venue, args.weights, args.device, args.confidence,
                                      args.stationary_fraction, obstruction_fraction,
                                      max_sample_gap_s=settings.max_sample_gap_s)
                on_attached = None
                if args.ready_fd is not None:
                    first = next(frames, None)
                    if first is None or (replay["usable_until_s"] is not None
                                         and first.file_time_s >= replay["usable_until_s"]):
                        raise ValueError("Replay has no usable video frames")
                    frames = chain((first,), frames)
                    os.write(args.ready_fd, b"1")
                    if args.demo_control_fd is None:
                        os.close(args.ready_fd)
                    else:
                        with os.fdopen(args.demo_control_fd) as control:
                            args.session_id = control.readline().strip()
                        if not args.session_id:
                            raise ValueError("Replay startup was cancelled.")

                        def on_attached():
                            os.write(args.ready_fd, b"A")
                            os.close(args.ready_fd)
                result = run_replay(client, venue, replay, frames, readings, args.evidence_root, settings,
                                    session_id=args.session_id, on_attached=on_attached)
    except httpx.HTTPStatusError as error:
        parser.exit(1, f"{error.request.method} {error.request.url.path}: {error.response.text}\n")
    except (ValueError, OSError, httpx.RequestError) as error:
        parser.exit(1, f"Replay failed: {error}\n")
    print(f"{result.session_id} ended after {result.duration_s:.3f} source seconds (frame {result.last_frame_index})")


if __name__ == "__main__":
    main()
