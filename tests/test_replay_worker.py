import json
from datetime import datetime, timezone
from pathlib import Path

import httpx
from PIL import Image

from floormind.replay import Frame, PerceptionWorker, TableReading, WorkerSettings


ROOT = Path(__file__).resolve().parent.parent
TABLE = "tbl_02"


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
            worker.observe(frame, source_time, {TABLE: reading},
                           seen_at=datetime(2026, 12, 5, 4, 0, int(source_time), tzinfo=timezone.utc))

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


def test_replay_paces_corrected_source_time_and_restarts_with_fresh_state(tmp_path):
    from datetime import timedelta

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
