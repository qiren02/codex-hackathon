import json
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from PIL import Image

from floormind.replay import Frame, PerceptionWorker, TableReading, WorkerSettings


ROOT = Path(__file__).resolve().parent.parent
TABLE = "tbl_02"


class DetectionBoxes(SimpleNamespace):
    def __len__(self):
        return len(self.xyxy)


@contextmanager
def observed_worker(tmp_path, venue):
    observations = []

    def receive(request):
        if request.url.path == "/observations":
            observations.append(json.loads(request.content))
        return httpx.Response(200)

    with httpx.Client(base_url="http://api", transport=httpx.MockTransport(receive)) as client:
        worker = PerceptionWorker(client, "ses_test", venue, "seg_1", tmp_path, WorkerSettings())
        yield worker, observations


def test_verified_empty_view_initializes_and_recovers_without_a_departure_cue(tmp_path):
    venue = json.loads((ROOT / "venues/venue_oshxona.json").read_text())
    with observed_worker(tmp_path, venue) as (worker, observations):
        for second in range(23):
            frame = Frame(second, second, Image.new("RGB", (1272, 720)))
            reading = TableReading(seated=False, confidence=0.9, visible=second != 11)
            worker.observe(frame, second, {TABLE: reading},
                           seen_at=datetime(2026, 12, 5, 4, 0, second, tzinfo=timezone.utc))

    assert [(body["kind"], body["video_time_s"], body["occupancy"], body["reason"])
            for body in observations] == [
        ("table_observation", 10, "vacant", "readiness_not_assessed"),
        ("table_observation", 11, "unknown", "view_blocked"),
        ("table_observation", 22, "vacant", "readiness_not_assessed"),
    ]
    assert all(body["readiness"] == "unknown" for body in observations)


def test_walking_track_does_not_accumulate_seated_time(tmp_path, monkeypatch):
    pytest.importorskip("cv2")
    numpy = pytest.importorskip("numpy")
    pytest.importorskip("ultralytics")

    from floormind.replay_vision import YoloPeople

    venue = json.loads((ROOT / "venues/venue_oshxona.json").read_text())
    venue["camera"].update(frame_width=120, frame_height=120, ignore_polygons=[])
    table = next(table for table in venue["tables"] if table["table_id"] == TABLE)
    table["region"]["seating_polygon"] = [[0, 0], [100, 0], [100, 100], [0, 100]]

    class Tracker:
        def track(self, image, **kwargs):
            x = int(image[0, 0, 2])
            coords = [] if x == 0 else [[x - 3, 40, x + 3, 60]]
            ids = SimpleNamespace(int=lambda: numpy.array([1])) if coords else None
            boxes = DetectionBoxes(xyxy=numpy.array(coords), id=ids, conf=numpy.array([0.9] * len(coords)))
            return [SimpleNamespace(boxes=boxes)]

    monkeypatch.setattr("floormind.replay_vision.YOLO", lambda _weights: Tracker())
    detector = YoloPeople(venue, "test", "cpu", 0.25, 0.15, 0.4)
    with observed_worker(tmp_path, venue) as (worker, observations):
        for index in range(22):
            second = index / 2
            # One ambiguous miss after the person stops is short enough to keep the new hold.
            x = 0 if index == 15 else min(7 + 8 * index, 95)
            frame = Frame(index, second, Image.new("RGB", (120, 120), (x, 0, 0)))
            worker.observe(frame, second, detector(frame, second),
                           seen_at=datetime(2026, 12, 5, 4, 0, int(second), tzinfo=timezone.utc))

    assert [(body["video_time_s"], body["occupancy"]) for body in observations] == [(10.5, "occupied")]


def test_calibrated_tabletop_requires_visible_positive_evidence_through_the_hold(tmp_path, monkeypatch):
    pytest.importorskip("cv2")
    numpy = pytest.importorskip("numpy")
    pytest.importorskip("ultralytics")

    from floormind.replay_vision import YoloPeople

    venue = json.loads((ROOT / "venues/venue_oshxona.json").read_text())
    venue["camera"].update(
        frame_width=120, frame_height=120, readiness_mode="detect",
        ignore_polygons=[[[100, 20], [109, 20], [109, 40], [100, 40]]],
    )
    table = next(table for table in venue["tables"] if table["table_id"] == TABLE)
    table["region"].update(
        seating_polygon=[[5, 5], [45, 5], [45, 80], [5, 80]],
        tabletop_polygon=[[55, 10], [115, 10], [115, 70], [55, 70]],
        fixed_items=[[[90, 20], [99, 20], [99, 40], [90, 40]]],
        verified_empty_when_no_people=True,
        ready_class_id=80,
    )

    def detection_result(coords, class_ids):
        boxes = DetectionBoxes(xyxy=numpy.array(coords), cls=numpy.array(class_ids),
                               id=None, conf=numpy.array([0.92] * len(coords)))
        return [SimpleNamespace(boxes=boxes)]

    class Detector:
        def track(self, image, **kwargs):
            if int(image[0, 0, 2]) in {16, 29}:
                return detection_result([[56, 12, 100, 62]], [0])
            return detection_result([], [])

        def predict(self, image, **kwargs):
            second = int(image[0, 0, 2])
            if 11 <= second <= 22:
                return detection_result([[72, 22, 78, 32]], [45])
            if 23 <= second <= 29:
                return detection_result([[77, 22, 83, 32]], [80])
            return detection_result([[91, 22, 97, 32], [101, 22, 107, 32], [8, 20, 13, 25]],
                                    [45, 80, 80])

    monkeypatch.setattr("floormind.replay_vision.YOLO", lambda _weights: Detector())
    detector = YoloPeople(venue, "test", "cpu", 0.25, 0.15, 0.4)
    with observed_worker(tmp_path, venue) as (worker, observations):
        for second in range(36):
            frame = Frame(second, second, Image.new("RGB", (120, 120), (second, 0, 0)))
            worker.observe(frame, second, detector(frame, second),
                           seen_at=datetime(2026, 12, 5, 4, 0, second, tzinfo=timezone.utc))

    assert all(body["kind"] == "table_observation" and body["occupancy"] == "vacant" for body in observations)
    assert [(body["video_time_s"], body["readiness"], body["reason"]) for body in observations] == [
        (10, "unknown", "dishes_unsure"),
        (15, "unknown", "dishes_unsure"),
        (16, "unknown", "tabletop_blocked"),
        (17, "unknown", "dishes_unsure"),
        (22, "needs_clearing", "dishes_detected"),
        (23, "unknown", "dishes_unsure"),
        (28, "ready", "tabletop_clear"),
        (29, "unknown", "tabletop_blocked"),
        (30, "unknown", "dishes_unsure"),
        (35, "unknown", "dishes_unsure"),
    ]


def test_complete_departure_is_cued_before_vacancy_and_returns_invalidate_it(tmp_path):
    venue = json.loads((ROOT / "venues/venue_oshxona.json").read_text())
    commands = []

    def receive(request):
        body = json.loads(request.content)
        commands.append((request.url.path, body))
        return httpx.Response(200, json={"evidence_id": body.get("evidence_id")})

    with httpx.Client(base_url="http://api", transport=httpx.MockTransport(receive)) as client:
        worker = PerceptionWorker(client, "ses_fixture", venue, "seg_1", tmp_path, WorkerSettings(),
                                  source_kind="fixture_script")
        readings = {
            6: TableReading(seated=True, confidence=0.9),  # a partial departure
            7: TableReading(seated=None, confidence=None),  # an uncertain remaining roster
            8: TableReading(seated=False, confidence=0.9, complete_departure=True),
            9: TableReading(seated=False, confidence=0.9, complete_departure=True),
            10: TableReading(seated=True, confidence=0.9),
            11: TableReading(seated=False, confidence=0.9, complete_departure=True),
            12: TableReading(seated=False, confidence=0.9, complete_departure=True),
            13: TableReading(seated=None, confidence=None, visible=False),
        }
        for index in range(53):
            source_time = index / 4
            reading = readings.get(int(source_time), TableReading(seated=True, confidence=0.9))
            frame = Frame(index, source_time, Image.new("RGB", (1272, 720), (index, 42, 42)))
            sampled_at = datetime(2026, 12, 5, 4, tzinfo=timezone.utc) + timedelta(seconds=source_time)
            worker.observe(frame, source_time, {TABLE: reading}, seen_at=sampled_at, frame_read_at=sampled_at,
                           detected_at=sampled_at + timedelta(milliseconds=40))

    observations = [body for path, body in commands if path == "/observations"]
    assert [(body["kind"], body["video_time_s"]) for body in observations] == [
        ("table_observation", 5), ("likely_departure", 9), ("likely_departure_invalidated", 10),
        ("table_observation", 10), ("likely_departure", 12), ("likely_departure_invalidated", 13),
        ("table_observation", 13),
    ]
    occupied, cue, returned, refresh, second_cue, blocked, unknown = observations
    assert occupied["occupancy"] == refresh["occupancy"] == "occupied"
    assert occupied["occupant_count"] is None and occupied["readiness"] is None
    assert unknown["occupancy"] == "unknown"
    assert cue["cue_started_at"] == "2026-12-05T04:00:08Z" and cue["visibility"] == "usable"
    assert cue["timings"] == {
        "frame_read_at": "2026-12-05T04:00:09Z",
        "detection_completed_at": "2026-12-05T04:00:09.040000Z",
        "cue_created_at": "2026-12-05T04:00:09.040000Z",
    }
    assert returned["reason"] == "guest_returned"
    assert blocked["reason"] == "view_blocked"
    assert returned["invalidates_observation_id"] == cue["observation_id"]
    assert blocked["invalidates_observation_id"] == second_cue["observation_id"]
    evidence = {body["evidence_id"]: body for path, body in commands if path == "/evidence"}
    for observation in observations:
        record = evidence[observation["evidence_id"]]
        assert record["video_time_s"] == observation["video_time_s"]
        assert record["camera_id"] == "cam_oshxona_1" and record["table_id"] == TABLE
        assert record["source_kind"] == "fixture_script" and record["provenance"] == "simulation"
        assert all((tmp_path / path).is_file() for path in record["files"].values())


def test_tabletop_obstruction_invalidates_a_departure_cue_without_resetting_vacancy(tmp_path):
    venue = json.loads((ROOT / "venues/venue_oshxona.json").read_text())
    venue["camera"]["readiness_mode"] = "detect"
    start = datetime(2026, 12, 5, 4, tzinfo=timezone.utc)
    visibility = {6: False, 7: False, 9: False, 10: None, 12: False, 16: False}

    with observed_worker(tmp_path, venue) as (worker, observations):
        for second in range(17):
            reading = TableReading(seated=second < 6, confidence=0.9, complete_departure=second >= 6,
                                   tabletop_visible=visibility.get(second, True))
            frame = Frame(second, second, Image.new("RGB", (1272, 720), (second, 42, 42)))
            worker.observe(frame, second, {TABLE: reading}, seen_at=start + timedelta(seconds=second))

    assert [(body["kind"], body["video_time_s"]) for body in observations] == [
        ("table_observation", 5), ("likely_departure", 11), ("likely_departure_invalidated", 12),
        ("likely_departure", 14), ("likely_departure_invalidated", 16), ("table_observation", 16),
    ]
    occupied, first_cue, blocked, next_cue, blocked_again, vacancy = observations
    assert occupied["occupancy"] == "occupied"
    assert first_cue["cue_started_at"] == "2026-12-05T04:00:10Z"
    assert next_cue["cue_started_at"] == "2026-12-05T04:00:13Z"
    assert blocked["reason"] == blocked_again["reason"] == "view_blocked"
    assert blocked["invalidates_observation_id"] == first_cue["observation_id"]
    assert blocked_again["invalidates_observation_id"] == next_cue["observation_id"]
    assert (vacancy["occupancy"], vacancy["readiness"], vacancy["reason"]) == (
        "vacant", "unknown", "tabletop_blocked",
    )


def test_replay_paces_corrected_source_time_and_restarts_with_fresh_state(tmp_path):
    from fastapi.testclient import TestClient

    from floormind.api import create_app
    from floormind.replay import run_replay

    elapsed = 0.0
    wall_start = datetime(2026, 12, 5, 4, tzinfo=timezone.utc)

    def sleep(seconds):
        nonlocal elapsed
        elapsed += seconds

    def clock():
        return wall_start + timedelta(seconds=elapsed)

    evidence_root = tmp_path / "evidence"
    client = TestClient(create_app(tmp_path / "state.sqlite3", clock=clock, evidence_root=evidence_root))
    venue = client.get("/venues/venue_oshxona").json()
    r1, r1b = venue["camera"]["replays"]
    settings = WorkerSettings()
    sampled = []

    def frames(last_frame):
        for index in range(last_frame + 1):
            color = 12 if index == 13 else index
            yield Frame(index, index / 4, Image.new("RGB", (1272, 720), (color, 17, 19)))

    def read(frame, source_s):
        sampled.append((frame.index, source_s, elapsed))
        return {TABLE: TableReading(seated=True, confidence=0.91)}

    first = run_replay(client, venue, r1, frames(106), read, evidence_root, settings,
                       monotonic=lambda: elapsed, sleep=sleep, clock=clock)
    assert first.duration_s == 33.95
    assert first.last_frame_index == 96
    assert (15, 5.25, 5.25) in sampled
    assert all(index not in (13, 97, 98) for index, _, _ in sampled)
    first_state = client.get("/state").json()
    first_table = first_state["tables"][1]
    old_evidence_id = first_table["evidence_id"]
    assert old_evidence_id
    assert first_state["feed"]["status"] == "ended"
    assert first_state["feed"]["last_new_frame_video_s"] == 33.6
    assert first_table["last_reliable_video_s"] > 25
    assert first_table["reason"] == "feed_ended"
    assert all(table["reason"] == "not_monitored" for table in first_state["tables"] if not table["monitored"])

    sampled.clear()
    second = run_replay(client, venue, r1b, frames(23), read, evidence_root, settings,
                        monotonic=lambda: elapsed, sleep=sleep, clock=clock)
    assert second.duration_s == 6.0 and second.last_frame_index == 23
    assert (20, 5.0, 38.95) in sampled
    second_state = client.get("/state").json()
    assert second_state["replay_id"] == "oshxona_202702"
    assert second_state["venue_id"] == first_state["venue_id"] == "venue_oshxona"
    assert second.session_id != first.session_id
    assert second_state["tables"][1]["last_reliable_video_s"] == 5.0
    assert client.get(f"/evidence/{old_evidence_id}/crop.jpg").status_code == 404
    stale_write = client.post("/observations", json={"session_id": first.session_id, "command_id": "cmd_late"})
    assert stale_write.status_code == 409

    restart = run_replay(client, venue, r1b, frames(12), read, evidence_root, settings,
                         monotonic=lambda: elapsed, sleep=sleep, clock=clock)
    assert restart.session_id != second.session_id
    assert client.get("/state").json()["tables"][1]["last_reliable_video_s"] is None


def test_replay_recovers_from_a_detector_stall_using_fresh_seating_evidence(tmp_path):
    from fastapi.testclient import TestClient

    from floormind.api import create_app
    from floormind.replay import run_replay

    elapsed = 0.0
    wall_start = datetime(2026, 12, 5, 4, tzinfo=timezone.utc)

    def sleep(seconds):
        nonlocal elapsed
        elapsed += seconds

    def clock():
        return wall_start + timedelta(seconds=elapsed)

    evidence_root = tmp_path / "evidence"
    client = TestClient(create_app(tmp_path / "state.sqlite3", clock=clock, evidence_root=evidence_root))
    venue = client.get("/venues/venue_oshxona").json()
    replay = venue["camera"]["replays"][1]
    frames = (Frame(index, index / 2, Image.new("RGB", (320, 180), (index, 17, 19))) for index in range(35))

    def read(frame, source_s):
        if source_s == 10:
            assert client.get("/state").json()["tables"][1]["occupancy"] == "occupied"
            sleep(11)
            stalled = client.get("/state").json()
            assert stalled["feed"]["status"] == "worker_down"
            assert stalled["tables"][1]["occupancy"] == "unknown"
        return {TABLE: TableReading(seated=True, confidence=0.91)}

    run = run_replay(client, venue, replay, frames, read, evidence_root, WorkerSettings(),
                     monotonic=lambda: elapsed, sleep=sleep, clock=clock)
    events = client.get("/events", params={"session_id": run.session_id}).json()["events"]
    feed_states = [event["payload"]["status"] for event in events if event["type"] == "feed_status_changed"]
    assert feed_states[-3:] == ["worker_down", "playing", "ended"]
    occupied = [event for event in events if event["type"] == "table_state_changed"
                and event["payload"]["occupancy"] == "occupied"]
    assert [event["video_time_s"] for event in occupied] == [5, 15.5]
    recovered = client.get(f"/evidence/{occupied[-1]['payload']['evidence_id']}").json()
    assert recovered["frame_index"] == 31
    assert client.get("/state").json()["tables"][1]["reason"] == "feed_ended"
