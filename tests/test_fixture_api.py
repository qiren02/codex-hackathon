import json
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from floormind.api import create_app


@pytest.fixture
def wall_clock():
    class Clock:
        def __init__(self):
            self.now = datetime(2026, 12, 5, 4, tzinfo=UTC)

        def __call__(self):
            return self.now

        def advance(self, seconds):
            self.now += timedelta(seconds=seconds)

    return Clock()


@pytest.fixture
def client(tmp_path, wall_clock):
    with TestClient(create_app(tmp_path / "state.sqlite3", clock=wall_clock, evidence_root=tmp_path / "evidence")) as client:
        yield client


def start(client, command_id="cmd_start", **overrides):
    request = {
        "command_id": command_id,
        "venue_id": "venue_xynese",
        "mode": "fixture",
        "label": "F0",
        "initial_dispatch_hold": True,
        **overrides,
    }
    response = client.post("/sessions", json=request)
    assert response.status_code == 201, response.json()
    return response.json()["session_id"]


def test_fixture_session_exposes_the_shared_layout_snapshot_and_first_event(client):
    session = start(client)
    venue = client.get("/venue").json()
    state = client.get("/state").json()
    assert venue["camera"]["camera_id"] == "cam_xynese_1"
    assert [(table["table_id"], table["capacity"]) for table in venue["tables"]] == [
        ("tbl_01", 2), ("tbl_02", 4), ("tbl_03", 4), ("tbl_04", 2)
    ]
    assert state["session_id"] == session
    assert state["revision"] == 1
    assert state["replay_id"] is None
    assert state["footage_kind"] == "none"
    assert state["segment_id"] == "seg_1"
    assert state["dispatch_hold"]["hold"] is True
    assert {table["occupancy"] for table in state["tables"]} == {"unknown"}
    assert state["owner_summary"] == {"status": "unavailable"}
    assert state["ranking"] is None
    assert not state["tasks"]
    events = client.get("/events", params={"session_id": session, "after": 0}).json()
    assert [(event["cursor"], event["type"]) for event in events["events"]] == [
        (1, "session_started")
    ]
    assert events["events"][0]["session_id"] == session


def post(client, session, command_id, route, *, expected=200, **body):
    response = client.post(route, json={"session_id": session, "command_id": command_id, **body})
    assert response.status_code == expected, response.json()
    return response.json()


def test_host_staff_and_dispatch_inputs_share_the_snapshot_and_event_log(client):
    session = start(client)
    party = post(client, session, "cmd_party", "/host/parties", size=2, status="waiting", source="host")
    post(client, session, "cmd_size", "/host/parties",
         party_id=party["party_id"], size=4, status="waiting", source="host")
    post(client, session, "cmd_same", "/host/parties",
         party_id=party["party_id"], size=4, status="waiting", source="host")
    waiting = client.get("/state").json()
    assert waiting["stamps"]["demand_rev"] == 2
    assert waiting["waiting_parties"][0]["size"] == 4

    post(client, session, "cmd_seat", "/host/parties",
         party_id=party["party_id"], size=4, status="seated", table_id="tbl_02", source="host")
    post(client, session, "cmd_leave", "/host/parties",
         party_id=party["party_id"], size=4, status="left", source="host")
    post(client, session, "cmd_server", "/staff/checkins",
         staff_id="stf_aisha", name="Aisha", role="server", status="in")
    assert client.get("/state").json()["staff"][0]["eligible_for_new_task"] is True
    post(client, session, "cmd_busy", "/staff/stf_aisha/availability", available=False)
    post(client, session, "cmd_release", "/dispatch/hold", hold=False, reason="Operator released")
    state = client.get("/state").json()
    assert state["waiting_parties"][0]["status"] == "left"
    assert state["stamps"] == {"demand_rev": 4, "staff_rev": 2, "candidate_rev": 0}
    assert state["staff"][0]["eligible_for_new_task"] is False
    assert state["dispatch_hold"]["hold"] is False
    assert state["tasks"] == []
    events = client.get("/events", params={"session_id": session, "after": 1}).json()["events"]
    assert [event["type"] for event in events] == [
        "waiting_party_changed", "waiting_party_changed", "waiting_party_changed", "waiting_party_changed",
        "staff_checked_in", "staff_availability_changed", "dispatch_hold_changed",
    ]
    assert {event["provenance"] for event in events} == {"external"}


def test_f0_sends_simulated_facts_through_the_write_routes(client, tmp_path):
    from floormind.fixtures import play_fixture

    snapshots = []
    result = play_fixture(client, "f0", evidence_root=tmp_path / "evidence",
                          on_step=lambda step, _: snapshots.append(client.get("/state").json()))
    states = [next(table for table in snapshot["tables"] if table["table_id"] == "tbl_02")
              for step, snapshot in zip(result.steps, snapshots, strict=True)
              if step["path"] == "/observations" and step["body"]["kind"] == "table_observation"]
    assert [(table["occupancy"], table["occupant_count"], table["readiness"]) for table in states] == [
        ("vacant", 0, "ready"),
        ("vacant", 0, "ready"),
        ("unknown", None, "unknown"),
        ("vacant", 0, "unknown"),
        ("vacant", 0, "ready"),
    ]
    assert all(table["provenance"] == "simulation" for table in states)
    assert all(snapshot["tasks"] == [] for snapshot in snapshots)
    assert states[0]["table_rev"] == states[1]["table_rev"]
    last = states[-1]
    metadata = client.get(f"/evidence/{last['evidence_id']}").json()
    assert (metadata["session_id"], metadata["table_id"], metadata["camera_id"],
            metadata["video_time_s"], metadata["source_kind"]) == (
        result.session_id, "tbl_02", "cam_xynese_1", 24, "fixture_script"
    )
    for image_url in (last["evidence_crop_url"], f"/evidence/{last['evidence_id']}/frame.jpg"):
        response = client.get(image_url)
        assert response.status_code == 200
        assert response.headers["content-type"] == "image/jpeg"
        assert response.content.startswith(b"\xff\xd8")
    events = client.get("/events", params={"session_id": result.session_id}).json()["events"]
    changed = [event for event in events if event["type"] == "table_state_changed"]
    assert len(changed) == 4
    assert all((event["actor"], event["provenance"]) == ("fixture", "simulation") for event in changed)


def fixture_heartbeat(client, session, command_id, index, video_time, playback="playing", speed=1, **fields):
    return post(client, session, command_id, "/observations",
                kind="heartbeat", actor="fixture", provenance="simulation",
                segment_id="seg_1", frame_index=index, video_time_s=video_time,
                playback=playback, playback_speed=speed, **fields)


def fixture_table(client, session, command_id, table_id, video_time, **fields):
    observation = {
        "kind": "table_observation", "actor": "fixture", "provenance": "simulation",
        "table_id": table_id, "video_time_s": video_time,
        "occupancy": "vacant", "occupant_count": 0, "readiness": "ready",
        "reason": "tabletop_clear", "confidence": 0.9, "detections": {}, "timings": {},
        **fields,
    }
    return post(client, session, command_id, "/observations", **observation)


def test_feed_uses_wall_time_for_pause_freeze_worker_timeout_and_end(client, wall_clock):
    session = start(client)
    fixture_heartbeat(client, session, "cmd_heartbeat", 0, 0, speed=2, frame_hash="first")
    fixture_table(client, session, "cmd_ready", "tbl_02", 0)
    wall_clock.advance(1)
    fixture_heartbeat(client, session, "cmd_pause", 0, 0, "paused", speed=2)
    wall_clock.advance(4)
    state = client.get("/state").json()
    assert state["feed"]["status"] == "paused"
    assert state["tables"][1]["occupancy"] == "vacant"
    assert state["tables"][1]["stale"] is True

    fixture_heartbeat(client, session, "cmd_resume", 0, 0, speed=2)
    fixture_heartbeat(client, session, "cmd_new", 30, 2, speed=2, frame_hash="second")
    fixture_table(client, session, "cmd_restore", "tbl_02", 2)
    wall_clock.advance(2)
    fixture_heartbeat(client, session, "cmd_held", 31, 4, speed=2, frame_hash="second")
    assert client.get("/state").json()["feed"]["last_new_frame_video_s"] == 2
    wall_clock.advance(0.5)
    state = client.get("/state").json()
    assert state["feed"]["status"] == "frozen"
    assert state["tables"][1]["occupancy"] == "unknown"
    assert state["tables"][1]["reason"] == "feed_frozen"
    wall_clock.advance(9.5)
    state = client.get("/state").json()
    assert state["feed"]["status"] == "worker_down"
    assert state["tables"][1]["reason"] == "worker_down"

    fixture_heartbeat(client, session, "cmd_end", 31, 4, "ended", speed=2)
    wall_clock.advance(20)
    state = client.get("/state").json()
    assert state["feed"]["status"] == "ended"
    assert state["tables"][1]["reason"] == "feed_ended"
    events = client.get("/events", params={"session_id": session}).json()["events"]
    assert [event["payload"]["status"] for event in events if event["type"] == "feed_status_changed"] == [
        "paused", "playing", "frozen", "worker_down", "ended",
    ]


def test_late_repeat_correction_restores_last_distinct_feed_timestamp(client, wall_clock):
    session = start(client)
    fixture_heartbeat(client, session, "cmd_first", 10, 1)
    first = client.get("/state").json()["feed"]
    wall_clock.advance(2)
    fixture_heartbeat(client, session, "cmd_second", 20, 2, frame_hash="masked-frame")
    wall_clock.advance(2)
    fixture_heartbeat(client, session, "cmd_first_hash", 10, 1, frame_hash="masked-frame")

    state = client.get("/state").json()
    assert state["video_time_s"] == 2
    assert state["feed"]["last_new_frame_video_s"] == 1
    assert state["feed"]["last_new_frame_at"] == first["last_new_frame_at"]
    assert state["feed"]["status"] == "playing"

    wall_clock.advance(1)
    assert client.get("/state").json()["feed"]["status"] == "frozen"


@pytest.mark.parametrize("earlier_jpeg_first", [True, False])
def test_jpeg_registration_corrects_a_repeated_table_reading_and_feed_advance(
    client, tmp_path, wall_clock, earlier_jpeg_first,
):
    session = start(client)
    evidence_root = tmp_path / "evidence"
    evidence_root.mkdir()
    image = Image.new("RGB", (40, 40), "red")
    image.save(evidence_root / "first.jpg", comment=b"earlier")
    image.save(evidence_root / "second.jpg", comment=b"later")
    assert (evidence_root / "first.jpg").read_bytes() != (evidence_root / "second.jpg").read_bytes()

    def register(index, video_time, filename):
        evidence_id = f"evd_{index:016x}"
        post(client, session, f"cmd_jpeg_{index}", "/evidence", evidence_id=evidence_id,
             table_id="tbl_02", camera_id="cam_xynese_1", segment_id="seg_1",
             frame_index=index, video_time_s=video_time, source_kind="fixture_script",
             files={"frame": filename, "crop": filename}, actor="fixture", provenance="simulation")
        return evidence_id

    fixture_heartbeat(client, session, "cmd_first_frame", 10, 1)
    fixture_table(client, session, "cmd_other_table", "tbl_01", 1, frame_index=10)
    before = client.get("/state").json()
    wall_clock.advance(2)
    if earlier_jpeg_first:
        register(10, 1, "first.jpg")
        observation = {}
    else:
        observation = {"evidence_id": register(20, 2, "second.jpg")}
        registered = client.get("/state").json()
        assert registered["video_time_s"] == before["video_time_s"]
        assert registered["feed"]["last_new_frame_at"] == before["feed"]["last_new_frame_at"]
        assert registered["tables"] == before["tables"]
    fixture_heartbeat(client, session, "cmd_second_frame", 20, 2)
    fixture_table(client, session, "cmd_ready", "tbl_02", 2, frame_index=20, **observation)
    accepted = client.get("/state").json()
    assert accepted["tables"][1]["readiness"] == "ready"
    assert accepted["feed"]["last_new_frame_video_s"] == 2

    if earlier_jpeg_first:
        later_evidence = register(20, 2, "second.jpg")
    else:
        register(10, 1, "first.jpg")
        later_evidence = observation["evidence_id"]
    corrected = client.get("/state").json()
    assert corrected["video_time_s"] == 2
    assert corrected["feed"]["last_new_frame_video_s"] == 1
    assert corrected["feed"]["last_new_frame_at"] == before["feed"]["last_new_frame_at"]
    assert corrected["feed"]["worker_heartbeat_at"] == accepted["feed"]["worker_heartbeat_at"]
    assert corrected["tables"][0] == accepted["tables"][0]
    table = corrected["tables"][1]
    assert (table["occupancy"], table["readiness"], table["stale"]) == ("unknown", "unknown", True)
    assert table["last_reliable_video_s"] is None
    assert table["table_rev"] == accepted["tables"][1]["table_rev"] + 1

    result = fixture_table(client, session, "cmd_repeated", "tbl_02", 2, evidence_id=later_evidence)
    assert (result["result"], result["table_rev"]) == ("ignored", table["table_rev"])
    wall_clock.advance(3)
    assert client.get("/state").json()["feed"]["status"] == "frozen"


def test_known_repeat_can_link_a_later_frame_through_another_hash(client):
    session = start(client)
    fixture_heartbeat(client, session, "cmd_first", 10, 1, frame_hash="masked-frame")
    fixture_heartbeat(client, session, "cmd_repeat", 20, 2, frame_hash="masked-frame")
    fixture_table(client, session, "cmd_ready", "tbl_02", 3, frame_index=30)
    fixture_heartbeat(client, session, "cmd_latest_sha", 30, 3, frame_sha256="shared-full-frame")

    fixture_heartbeat(client, session, "cmd_repeat_sha", 20, 2, frame_sha256="shared-full-frame")

    state = client.get("/state").json()
    assert (state["tables"][1]["readiness"], state["tables"][1]["stale"]) == ("unknown", True)
    assert state["feed"]["last_new_frame_video_s"] == 1


@pytest.mark.parametrize("include_index", [True, False])
@pytest.mark.parametrize("table_reading_first", [False, True])
def test_repeated_heartbeat_frame_cannot_restore_a_table_without_evidence(client, include_index, table_reading_first):
    session = start(client)
    if table_reading_first:
        fixture_table(client, session, "cmd_initial_reading", "tbl_01", 0)
    fixture_heartbeat(client, session, "cmd_first_frame", 1, 0, frame_hash="first")
    fixture_heartbeat(client, session, "cmd_second_frame", 2, 1, frame_hash="second")
    fixture_table(client, session, "cmd_blocked", "tbl_02", 1, frame_index=2, reason="view_blocked")
    fixture_heartbeat(client, session, "cmd_repeat", 3, 2, frame_hash="first")

    frame = {"frame_index": 3} if include_index else {}
    ignored = fixture_table(client, session, "cmd_repeat_table", "tbl_02", 2, **frame)
    state = client.get("/state").json()
    assert ignored["result"] == "ignored"
    assert state["tables"][1]["reason"] == "view_blocked"
    assert state["feed"]["last_new_frame_video_s"] == 1

    fixture_heartbeat(client, session, "cmd_new_frame", 4, 3, frame_hash="third")
    ignored = fixture_table(client, session, "cmd_late_repeat", "tbl_03", 2, **frame)
    assert ignored["result"] == "ignored"

    # A delayed crop-free observation of a distinct frame is still valid for another table.
    distinct = fixture_table(client, session, "cmd_other_table", "tbl_03", 1, frame_index=2)
    assert distinct["result"] == "changed"
    recovered = fixture_table(client, session, "cmd_clear_view", "tbl_02", 3)
    assert recovered["result"] == "changed"


@pytest.mark.parametrize("initial_kind", ["heartbeat", "table_observation"])
@pytest.mark.parametrize("advance_feed", [False, True])
def test_frame_index_cannot_be_reused_with_a_different_source_time(client, tmp_path, initial_kind, advance_feed):
    from floormind.fixtures import render_evidence

    session = start(client)
    fixture_table(client, session, "cmd_blocked", "tbl_02", 0, frame_index=9, reason="view_blocked")
    if initial_kind == "heartbeat":
        fixture_heartbeat(client, session, "cmd_frame", 10, 1)
    else:
        fixture_table(client, session, "cmd_frame", "tbl_01", 1, frame_index=10)
    if advance_feed:
        fixture_heartbeat(client, session, "cmd_advance", 11, 3)

    attempts = [
        fixture_heartbeat(client, session, "cmd_conflicting_heartbeat", 10, 2, expected=422),
        fixture_table(client, session, "cmd_conflicting_fact", "tbl_02", 2, frame_index=10, expected=422),
    ]
    fields = {
        "evidence_id": "evd_0000000000000001", "table_id": "tbl_02", "camera_id": "cam_xynese_1",
        "segment_id": "seg_1", "video_time_s": 2, "frame_index": 10, "source_kind": "fixture_script",
    }
    venue = client.get("/venue").json()
    files = render_evidence(tmp_path / "evidence", "test", session, venue, fields)
    attempts.append(post(client, session, "cmd_conflicting_crop", "/evidence", expected=422,
                         **fields, files=files, actor="fixture", provenance="simulation"))
    assert all(response["reasons"] == ["frame_identity_conflict"] for response in attempts)
    assert client.get("/state").json()["tables"][1]["reason"] == "view_blocked"

    result = fixture_table(client, session, "cmd_matching_reading", "tbl_02", 1, frame_index=10)
    assert result["result"] == "changed"
    table = client.get("/state").json()["tables"][1]
    assert (table["readiness"], table["last_reliable_video_s"]) == ("ready", 1)

    new_session = start(client, "cmd_new_session")
    fixture_heartbeat(client, new_session, "cmd_new_frame", 10, 2)
    assert client.get("/state").json()["feed"]["last_new_frame_video_s"] == 2


def test_delayed_readings_cannot_restore_a_table_invalidated_when_worker_went_down(client, wall_clock):
    session = start(client)
    fixture_table(client, session, "cmd_initial", "tbl_02", 0, frame_index=100)
    fixture_heartbeat(client, session, "cmd_before_outage", 200, 9)
    wall_clock.advance(11)
    before = client.get("/state").json()
    assert before["feed"]["status"] == "worker_down"
    assert before["tables"][1]["state_since_video_s"] == 9

    fixture_heartbeat(client, session, "cmd_resume", 300, 10)
    for index, video_time in ((120, 2), (200, 9), (199, 9.25)):
        ignored = fixture_table(client, session, f"cmd_delayed_{index}", "tbl_02", video_time, frame_index=index)
        assert ignored["result"] == "ignored"
    after = client.get("/state").json()
    assert after["feed"]["status"] == "playing"
    assert after["tables"][1] == before["tables"][1]

    recovered = fixture_table(client, session, "cmd_recovered", "tbl_02", 9.5, frame_index=250)
    assert recovered["result"] == "changed"
    table = client.get("/state").json()["tables"][1]
    assert (table["readiness"], table["state_since_video_s"], table["stale"]) == ("ready", 9.5, False)


def test_table_becomes_stale_on_its_own_source_time_while_feed_plays(client):
    session = start(client)
    fixture_heartbeat(client, session, "cmd_initial_frame", 0, 0)
    fixture_table(client, session, "cmd_initial_table", "tbl_02", 0)
    fixture_heartbeat(client, session, "cmd_15_seconds", 400, 15)
    assert client.get("/state").json()["tables"][1]["occupancy"] == "vacant"
    fixture_heartbeat(client, session, "cmd_after_15_seconds", 402, 15.05)
    stale = client.get("/state").json()
    assert stale["feed"]["status"] == "playing"
    assert stale["tables"][1]["occupancy"] == "unknown"
    assert stale["tables"][1]["reason"] == "stale"
    assert stale["tables"][1]["stale"] is True

    fixture_heartbeat(client, session, "cmd_newer_frame", 430, 16)
    delayed = fixture_table(client, session, "cmd_late_table", "tbl_02", 15, frame_index=400)
    assert delayed["result"] == "ignored"
    recovered = fixture_table(client, session, "cmd_current_table", "tbl_02", 15.05, frame_index=402)
    assert recovered["result"] == "changed"
    assert client.get("/state").json()["tables"][1]["stale"] is False


def test_shared_frame_crops_are_distinct_and_late_or_held_frames_cannot_refresh(client, tmp_path):
    from floormind.fixtures import render_evidence

    session = start(client)
    venue = client.get("/venue").json()
    root = tmp_path / "evidence"

    def evidence(n, table, index, source_time, files=None):
        identifier = f"evd_{n:016x}"
        fields = {
            "evidence_id": identifier, "table_id": table, "camera_id": "cam_xynese_1",
            "segment_id": "seg_1", "video_time_s": source_time, "frame_index": index,
            "source_kind": "fixture_script",
        }
        files = files or render_evidence(root, "test", session, venue, fields)
        post(client, session, f"cmd_evidence_{n}", "/evidence", **fields, files=files,
             actor="fixture", provenance="simulation")
        return identifier, files

    second_crop, _ = evidence(1, "tbl_02", 100, 4)
    first_crop, files = evidence(2, "tbl_01", 100, 4)
    assert client.get(f"/evidence/{first_crop}/frame.jpg").content == client.get(
        f"/evidence/{second_crop}/frame.jpg").content
    assert client.get(f"/evidence/{first_crop}/crop.jpg").content != client.get(
        f"/evidence/{second_crop}/crop.jpg").content
    fixture_table(client, session, "cmd_table_02", "tbl_02", 4, evidence_id=second_crop)
    fixture_table(client, session, "cmd_table_01", "tbl_01", 4, evidence_id=first_crop)
    first_rev = client.get("/state").json()["tables"][0]["table_rev"]
    held, _ = evidence(3, "tbl_01", 110, 5, files)
    without_crop = fixture_table(client, session, "cmd_held_without_crop", "tbl_03", 5, frame_index=110)
    assert without_crop["result"] == "ignored"
    late, _ = evidence(4, "tbl_01", 90, 3)
    for command, identifier, video_time in (("cmd_held", held, 5), ("cmd_late", late, 3)):
        result = fixture_table(client, session, command, "tbl_01", video_time,
                               evidence_id=identifier)
        assert result["result"] == "ignored"
    table = client.get("/state").json()["tables"][0]
    assert (table["last_reliable_video_s"], table["table_rev"], table["evidence_id"]) == (4, first_rev, first_crop)
    later, _ = evidence(5, "tbl_01", 120, 6)
    fixture_table(client, session, "cmd_later", "tbl_01", 6, evidence_id=later)
    table = client.get("/state").json()["tables"][0]
    assert (table["last_reliable_video_s"], table["table_rev"], table["evidence_id"]) == (6, first_rev, later)


def test_retries_return_the_original_response_and_replay_switch_resets_runtime(client):
    old_session = start(client)
    input_party = {"size": 2, "status": "waiting", "source": "host"}
    original = post(client, old_session, "cmd_party", "/host/parties", **input_party)
    post(client, old_session, "cmd_release", "/dispatch/hold", hold=False, reason="Release")
    assert post(client, old_session, "cmd_party", "/host/parties", **input_party) == original
    assert len(client.get("/state").json()["waiting_parties"]) == 1

    replay = start(client, "cmd_first_replay", mode="replay", replay_id="xynese_202812")
    replay_snapshot = client.get("/state").json()
    assert replay_snapshot["replay_id"] == "xynese_202812"
    assert replay_snapshot["waiting_parties"] == []
    assert replay_snapshot["stamps"]["demand_rev"] == 0
    assert replay_snapshot["video_time_s"] == 0
    rejected = client.post("/observations", json={
        "session_id": replay, "command_id": "cmd_simulated_in_replay", "kind": "table_observation",
        "actor": "fixture", "provenance": "simulation",
    })
    assert rejected.status_code == 422
    assert rejected.json()["reasons"] == ["simulation_not_allowed"]
    second = start(client, "cmd_second_replay", mode="replay", replay_id="xynese_202702")
    assert second not in (replay, old_session)
    assert client.get("/state").json()["replay_id"] == "xynese_202702"
    assert start(client, "cmd_first_replay", mode="replay", replay_id="xynese_202812") == replay
    assert client.get("/state").json()["session_id"] == second
    for stale in (replay, old_session):
        stale_cursor = client.get("/events", params={"session_id": stale, "after": 1})
        stale_write = client.post("/host/parties", json={
            "session_id": stale, "command_id": "cmd_party", **input_party,
        })
        for response in (stale_cursor, stale_write):
            assert response.status_code == 409
            assert response.json()["current_session_id"] == second


def test_older_view_cannot_repopulate_a_frozen_table(client, wall_clock):
    session = start(client)
    fixture_heartbeat(client, session, "cmd_started", 100, 5)
    wall_clock.advance(5)
    assert client.get("/state").json()["feed"]["status"] == "frozen"
    report = fixture_table(client, session, "cmd_delayed", "tbl_02", 4, frame_index=90)
    assert report["result"] == "ignored"
    assert client.get("/state").json()["tables"][1]["occupancy"] == "unknown"


@pytest.mark.parametrize("path,payload", [
    ("/decisions", {"decision_id": "dec_audit", "status": "failed", "kind": "hold",
                    "model_output": {"nested": [{"result": "INVALID_JSON_TOKEN"}]}}),
    ("/owner/summary", {"summary_id": "sum_audit", "status": "unavailable",
                        "coverage": {"nested": [{"result": "INVALID_JSON_TOKEN"}]}}),
])
@pytest.mark.parametrize("token", ["NaN", "Infinity", "-1e999", r'"\ud800"'])
def test_invalid_nested_json_is_rejected_before_storing_state_or_audit(client, path, payload, token):
    session = start(client)
    body = {"session_id": session, "command_id": "cmd_audit", **payload}
    content = json.dumps(body).replace('"INVALID_JSON_TOKEN"', token)
    response = client.post(path, content=content, headers={"content-type": "application/json"})
    assert response.status_code == 422
    assert response.json() == {"error": "rejected", "reasons": ["invalid_request"], "revision": 1}
    state = client.get("/state")
    assert state.status_code == 200
    assert state.json()["decisions"] == []
    assert state.json()["owner_summary"] == {"status": "unavailable"}
    events = client.get("/events", params={"session_id": session})
    assert events.status_code == 200
    assert [event["type"] for event in events.json()["events"]] == ["session_started"]

    valid = client.post(path, json=body)
    assert valid.status_code == 200


def mock_demo_worker(monkeypatch, *, failure=None):
    launches = []

    @contextmanager
    def prepare(base_url, venue_id, replay, evidence_root, speed, token):
        if failure == "prepare":
            raise OSError("worker preparation failed")

        def attach(session_id):
            if failure == "attach":
                raise OSError("worker attach failed")
            launches.append((session_id, venue_id, replay["replay_id"], speed))

        yield attach

    monkeypatch.setattr("floormind.api.prepare_replay_worker", prepare)
    return launches


def test_demo_replay_reset_replaces_sqlite_history_and_restarts_same_clip(tmp_path, monkeypatch):
    import sqlite3

    launches = mock_demo_worker(monkeypatch)
    db = tmp_path / "replay.sqlite3"
    app = create_app(db, evidence_root=tmp_path / "evidence", demo_replay_url="http://127.0.0.1:8000")
    with TestClient(app) as client:
        old = start(client, mode="replay", replay_id="xynese_202812")
        post(client, old, "cmd_party", "/host/parties", size=4, status="waiting", source="host")
        request = {"command_id": "cmd_reset", "session_id": old}
        response = client.post("/demo/replay/reset", json=request)
        assert response.status_code == 201, response.json()
        session = response.json()["session_id"]
        assert session != old
        state = client.get("/state").json()
        assert state["session_id"] == session
        assert state["replay_id"] == "xynese_202812"
        assert state["video_time_s"] == 0
        assert state["waiting_parties"] == []
        assert client.post("/demo/replay/reset", json=request).json() == response.json()
        assert launches == [(session, "venue_xynese", "xynese_202812", 1)]
        post(client, old, "cmd_delayed", "/host/parties", expected=409, size=4, status="waiting", source="host")

        with sqlite3.connect(db) as connection:
            assert connection.execute("SELECT session_id FROM sessions").fetchall() == [(session,)]
            for table in ("commands", "events", "aliases", "frames", "frame_identities", "evidence"):
                assert connection.execute(f"SELECT count(*) FROM {table} WHERE session_id = ?", (old,)).fetchone() == (0,)
            assert connection.execute("SELECT count(*) FROM commands WHERE command_id = 'cmd_start'").fetchone() == (0,)


def test_demo_replay_reset_is_disabled_on_standard_api(client):
    session = start(client, mode="replay", replay_id="xynese_202812")
    assert client.post("/demo/replay/reset", json={"session_id": session, "command_id": "cmd_reset"}).status_code == 404


@pytest.mark.parametrize("failure", ["prepare", "attach"])
def test_demo_replay_reset_keeps_state_when_worker_launch_fails(tmp_path, monkeypatch, failure):
    import sqlite3

    mock_demo_worker(monkeypatch, failure=failure)
    db = tmp_path / "state.sqlite3"
    with TestClient(create_app(db, demo_replay_url="http://127.0.0.1:8000")) as client:
        session = start(client, mode="replay", replay_id="xynese_202812")
        post(client, session, "cmd_waiting", "/host/parties", size=4, status="waiting", source="host")
        response = client.post("/demo/replay/reset", json={"session_id": session, "command_id": "cmd_reset"})
        assert response.status_code == 503
        state = client.get("/state").json()
        assert state["session_id"] == session
        assert len(state["waiting_parties"]) == 1
        with sqlite3.connect(db) as connection:
            assert connection.execute("SELECT session_id FROM sessions").fetchall() == [(session,)]


def test_demo_worker_loading_leaves_api_available_and_cannot_replace_a_new_session(tmp_path, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event

    ready = Event()
    release = Event()
    launches = []

    @contextmanager
    def prepare(*args):
        ready.set()
        assert release.wait(timeout=5)
        yield launches.append

    monkeypatch.setattr("floormind.api.prepare_replay_worker", prepare)
    app = create_app(tmp_path / "demo.sqlite3", demo_replay_url="http://127.0.0.1:8000")
    with TestClient(app) as client, ThreadPoolExecutor(max_workers=2) as pool:
        session = start(client, mode="replay", replay_id="xynese_202812")
        future = pool.submit(client.post, "/demo/replay/reset",
                             json={"session_id": session, "command_id": "cmd_reset"})
        try:
            assert ready.wait(timeout=2)
            replacement = pool.submit(start, client, "cmd_new_session").result(timeout=2)
        finally:
            release.set()
        response = future.result(timeout=2)
        assert response.status_code == 409
        assert response.json()["current_session_id"] == replacement
        assert client.get("/state").json()["session_id"] == replacement
        assert launches == []


def test_existing_replay_database_loads_with_the_renamed_layout(tmp_path, monkeypatch):
    from hashlib import sha256
    from pathlib import Path

    from floormind import api

    db = tmp_path / "state.sqlite3"
    layouts = tmp_path / "layouts"
    layouts.mkdir()
    current = Path(__file__).resolve().parents[1] / "venues" / "venue_xynese.json"
    (layouts / "venue_legacy.json").write_text(current.read_text().replace("xynese", "legacy"))
    with TestClient(create_app(db, venues_dir=layouts)) as client:
        session = start(client, venue_id="venue_legacy", mode="replay", replay_id="legacy_202812",
                        label="legacy_202812")
    monkeypatch.setattr(api, "PREVIOUS_VENUE_DIGEST", sha256(b"venue_legacy").hexdigest())
    with TestClient(create_app(db)) as client:
        state = client.get("/state").json()
        assert state["session_id"] == session
        assert state["venue_id"] == "venue_xynese"
        assert state["replay_id"] == "xynese_202812"
        assert client.get("/venue").json()["camera"]["camera_id"] == "cam_xynese_1"
        assert client.get("/events", params={"session_id": session}).json()["events"][0]["payload"]["label"] == "xynese_202812"


def end_demo_clip(client, session, *, speed=2):
    post(client, session, "cmd_end_clip", "/observations", actor="perception", provenance="observed",
         kind="heartbeat", segment_id="seg_1", video_time_s=20, frame_index=60,
         playback="ended", playback_speed=speed)


def test_demo_restart_preserves_history_and_rejects_stale_sessions(tmp_path, monkeypatch):
    import sqlite3

    launches = mock_demo_worker(monkeypatch)
    db = tmp_path / "replay.sqlite3"
    with TestClient(create_app(db, demo_replay_url="http://127.0.0.1:8000")) as client:
        old = start(client, mode="replay", replay_id="xynese_202702")
        assert post(client, old, "cmd_restart", "/demo/replay/restart", expected=422)["reasons"] == [
            "ended_replay_required",
        ]
        post(client, old, "cmd_waiting", "/host/parties", size=4, status="waiting", source="host")
        end_demo_clip(client, old)
        restarted = post(client, old, "cmd_restart", "/demo/replay/restart", expected=201)
        assert restarted["session_id"] != old
        assert post(client, old, "cmd_restart", "/demo/replay/restart", expected=201) == restarted
        post(client, old, "cmd_late_restart", "/demo/replay/restart", expected=409)
        state = client.get("/state").json()
        assert state["session_id"] == restarted["session_id"]
        assert state["replay_id"] == "xynese_202702"
        assert state["feed"]["playback_speed"] == 2
        assert state["video_time_s"] == 0
        assert state["waiting_parties"] == []
        assert launches == [(restarted["session_id"], "venue_xynese", "xynese_202702", 2)]
        with sqlite3.connect(db) as connection:
            assert connection.execute("SELECT session_id FROM sessions ORDER BY sequence").fetchall() == [
                (old,), (restarted["session_id"],),
            ]
            assert connection.execute("SELECT count(*) FROM events WHERE session_id = ?", (old,)).fetchone()[0] > 1
            assert connection.execute(
                "SELECT count(*) FROM commands WHERE session_id = ? AND command_id = 'cmd_waiting'", (old,),
            ).fetchone() == (1,)


@pytest.mark.parametrize("playback", ["playing", "ended"])
def test_demo_drill_commits_simulated_t2_assignment_and_can_return_to_cctv(tmp_path, monkeypatch, wall_clock, playback):
    mock_demo_worker(monkeypatch)
    db = tmp_path / "replay.sqlite3"
    with TestClient(create_app(db, clock=wall_clock, evidence_root=tmp_path / "evidence",
                               demo_replay_url="http://127.0.0.1:8000")) as client:
        old = start(client, mode="replay", replay_id="xynese_202812")
        post(client, old, "cmd_clip_status", "/observations", actor="perception", provenance="observed",
             kind="heartbeat", segment_id="seg_1", video_time_s=20, frame_index=60,
             playback=playback, playback_speed=2)
        result = post(client, old, "cmd_drill", "/demo/replay/staff-drill", expected=201)
        fixture = result["session_id"]
        assert post(client, old, "cmd_drill", "/demo/replay/staff-drill", expected=201) == result
        assert client.get("/demo/replay").json()["staff_drill_active"] is True
        wall_clock.advance(11)
        state = client.get("/state").json()
        assert (state["session_id"], state["mode"], state["footage_kind"]) == (fixture, "fixture", "none")
        assert state["replay_id"] is None
        by_table = {table["table_id"]: table for table in state["tables"]}
        assert by_table["tbl_02"]["provenance"] == "simulation"
        assert by_table["tbl_02"]["readiness"] == "unknown"
        assert sum(table["occupancy"] == "occupied" for table in by_table.values()) >= 2
        assert len(state["tasks"]) == 1
        task = state["tasks"][0]
        assert (task["task_id"], task["status"], task["table_id"], task["task_type"]) == (
            result["task_id"], "assigned", "tbl_02", "readiness_check",
        )
        assert task["provenance"] == "simulation"
        assert "simulated departure" in task["reason"]
        assert task["physical_outcome"]["status"] == "pending"
        assert task["assignee_staff_id"] == "stf_aisha"
        assert state["staff"][0]["committed_task_id"] == task["task_id"]
        events = client.get("/events", params={"session_id": fixture}).json()["events"]
        assert "Staff drill" in events[0]["payload"]["label"]
        assert {event["provenance"] for event in events if event["type"] in (
            "likely_departure", "table_state_changed", "task_assigned",
        )} == {"simulation"}
        evidence = client.get("/evidence/" + task["evidence_ids"][0]).json()
        assert evidence["source_kind"] == "fixture_script"
        assert client.get("/evidence/" + task["evidence_ids"][0] + "/crop.jpg").status_code == 200
        task_path = "/tasks/" + task["task_id"]
        post(client, fixture, "cmd_ack_drill", task_path + "/ack", staff_id="stf_aisha")
        post(client, fixture, "cmd_report_drill", task_path + "/report-done",
             staff_id="stf_aisha", outcome="table_not_ready")
        task = client.get("/state").json()["tasks"][0]
        assert task["reported"]["outcome"] == "table_not_ready"
        assert task["physical_outcome"]["status"] == "pending"

        restarted = post(client, fixture, "cmd_return", "/demo/replay/restart", expected=201)
        state = client.get("/state").json()
        assert state["session_id"] == restarted["session_id"]
        assert (state["mode"], state["replay_id"], state["feed"]["playback_speed"]) == (
            "replay", "xynese_202812", 2,
        )
        assert state["tasks"] == []
        assert client.get("/demo/replay").json()["staff_drill_active"] is False


def test_demo_replay_transitions_are_unavailable_on_standard_api_and_reject_regular_fixtures(client, tmp_path):
    paths = ("/demo/replay/restart", "/demo/replay/staff-drill")
    for route in paths:
        assert client.post(route, json={"session_id": "ses_old", "command_id": "cmd_transition"}).status_code == 404

    with TestClient(create_app(tmp_path / "demo.sqlite3", demo_replay_url="http://127.0.0.1:8000")) as demo:
        session = start(demo, label="Staff drill · simulated T2 departure and readiness")
        assert demo.get("/demo/replay").json()["staff_drill_active"] is False
        for route in paths:
            post(demo, session, "cmd_transition", route, expected=422)


def test_demo_drill_rolls_back_if_assignment_authority_rejects(tmp_path, monkeypatch):
    import sqlite3

    monkeypatch.setattr("floormind.operations.FixturePolicy.can_assign", lambda context: ["role_not_eligible"])
    db = tmp_path / "demo.sqlite3"
    evidence_root = tmp_path / "evidence"
    with TestClient(create_app(db, evidence_root=evidence_root, demo_replay_url="http://127.0.0.1:8000")) as client:
        session = start(client, mode="replay", replay_id="xynese_202812")
        end_demo_clip(client, session)
        post(client, session, "cmd_staff_drill", "/demo/replay/staff-drill", expected=503)
        assert client.get("/state").json()["session_id"] == session
        assert client.get("/demo/replay").json()["staff_drill_active"] is False
        assert list(evidence_root.iterdir()) == []
        with sqlite3.connect(db) as connection:
            assert connection.execute("SELECT session_id FROM sessions").fetchall() == [(session,)]
            assert connection.execute("SELECT count(*) FROM evidence").fetchone() == (0,)
