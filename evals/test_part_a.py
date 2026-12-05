"""Part A acceptance scenarios through the documented public interfaces."""

import json
import re
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from floormind.api import create_app
from floormind.fixtures import play_fixture, render_evidence
from floormind.ranked_demo import run_ranked_fixture
from floormind.replay import TableReading, TableStabilizer, WorkerSettings
from floormind.timed_demo import run_timed_fixture

ROOT = Path(__file__).resolve().parents[1]
FIXTURE = {"actor": "fixture", "provenance": "simulation"}
OBSERVED = {"actor": "perception", "provenance": "observed"}


@dataclass
class Clock:
    now: datetime = datetime(2026, 12, 5, 4, tzinfo=UTC)

    def __call__(self):
        return self.now


@dataclass
class Eval:
    client: TestClient
    evidence_root: Path
    clock: Clock

    def get(self, path, **params):
        return self.client.get(path, params=params).raise_for_status().json()

    def post(self, path, *, expected_status=200, **body):
        response = self.client.post(path, json={"command_id": f"cmd_eval_{uuid4().hex}", **body})
        assert response.status_code == expected_status, f"{path}: {response.status_code} {response.text}"
        return response.json()

    def events(self, session):
        events, cursor = [], 0
        while page := self.get("/events", session_id=session, after=cursor)["events"]:
            assert all(event["session_id"] == session for event in page)
            assert cursor < page[0]["cursor"]
            assert [event["cursor"] for event in page] == sorted({event["cursor"] for event in page})
            cursor = page[-1]["cursor"]
            events.extend(page)
        return events


@pytest.fixture
def evaluation(tmp_path):
    clock = Clock()
    evidence_root = tmp_path / "evidence"
    with TestClient(create_app(tmp_path / "state.sqlite3", evidence_root=evidence_root, clock=clock)) as client:
        yield Eval(client, evidence_root, clock)


def by_table(snapshot, table_id):
    return next(table for table in snapshot["tables"] if table["table_id"] == table_id)


def test_f0_recovery_preserves_unknown_and_provenance(evaluation):
    readings = []

    def collect(step, response):
        if step["body"].get("kind") == "table_observation":
            snapshot = evaluation.get("/state")
            assert snapshot["tasks"] == []
            readings.append(by_table(snapshot, "tbl_02"))

    run = play_fixture(evaluation.client, "f0", evidence_root=evaluation.evidence_root, on_step=collect)
    assert [(item["occupancy"], item["occupant_count"], item["readiness"]) for item in readings] == [
        ("vacant", 0, "ready"), ("vacant", 0, "ready"), ("unknown", None, "unknown"),
        ("vacant", 0, "unknown"), ("vacant", 0, "ready"),
    ]
    assert readings[0]["table_rev"] == readings[1]["table_rev"]
    changes = [event for event in evaluation.events(run.session_id) if event["type"] == "table_state_changed"]
    assert len(changes) == 4
    assert {(event["actor"], event["provenance"]) for event in changes} == {("fixture", "simulation")}
    crop = evaluation.client.get(readings[-1]["evidence_crop_url"]).raise_for_status()
    assert crop.headers["content-type"] == "image/jpeg"


@pytest.mark.parametrize(("fixture", "expected_order", "summary_status"), [
    ("f1", ["tbl_02", "tbl_01"], "available"),
    ("f1b", ["tbl_01", "tbl_02"], "insufficient_evidence"),
])
def test_contextual_clearing_and_owner_summary(evaluation, fixture, expected_order, summary_status):
    run = run_ranked_fixture(evaluation.client, fixture, evidence_root=evaluation.evidence_root)
    snapshot = evaluation.get("/state")
    events = evaluation.events(run.session_id)
    candidates = {item["candidate_id"]: item["table_id"] for item in snapshot["candidates"]}
    rankings = [event for event in events if event["type"] == "decision_recorded"
                and event["payload"]["ranking_published"]]
    party, = [event for event in events if event["type"] == "waiting_party_changed"]
    release, = [event for event in events if event["type"] == "dispatch_hold_changed" and not event["payload"]["hold"]]
    assignments = [event for event in events if event["type"] == "task_assigned"]
    assert rankings[0]["cursor"] < party["cursor"] < rankings[1]["cursor"] < release["cursor"] < assignments[0]["cursor"]
    assert [candidates[item] for item in rankings[0]["payload"]["candidate_ids"]] == ["tbl_01", "tbl_02"]
    assert [candidates[item] for item in rankings[1]["payload"]["candidate_ids"]] == expected_order
    assert [event["payload"]["table_id"] for event in assignments] == expected_order
    assert [event["payload"]["assignee_staff_id"] for event in assignments] == ["stf_aisha", "stf_ben"]
    assert all(event["payload"]["verification"]["provenance"] == "simulation" for event in assignments)
    assert {(task["table_id"], task["physical_outcome"]["status"], task["physical_outcome"]["provenance"])
            for task in snapshot["tasks"]} == {("tbl_01", "unresolved", "simulation"), ("tbl_02", "resolved", "simulation")}
    assert all(member["eligible_for_new_task"] for member in snapshot["staff"])

    evidence = by_table(snapshot, "tbl_02")["evidence_id"]
    supplied = {"summary_id": f"sum_eval_{fixture}", "status": summary_status, "source": "fixture_agent_stub",
                "window": {"from_video_s": 0, "to_video_s": snapshot["video_time_s"]}, "sample_size": 2,
                "coverage": {"unknown_s": 0, "overlap_s": 0, "limits": "Scripted inputs"},
                "constraints": [{"kind": "reset_delay" if summary_status == "available" else "insufficient_evidence",
                                 "evidence_ids": [evidence]}], "evidence_ids": [evidence], "next_action": "Review recorded waits"}
    evaluation.post("/owner/summary", session_id=run.session_id, **supplied)
    updated = evaluation.get("/state")
    assert updated["owner_summary"] == supplied
    assert (updated["ranking"], updated["stamps"]) == (snapshot["ranking"], snapshot["stamps"])
    assert evaluation.events(run.session_id)[-1]["type"] == "owner_summary_recorded"


@pytest.mark.parametrize(("choice", "expected_count"), [("check_readiness", 1), ("wait", 0)])
def test_t1_check_and_matched_wait(evaluation, choice, expected_count):
    run = run_timed_fixture(evaluation.client, choice, evidence_root=evaluation.evidence_root, clock=evaluation.clock)
    events = evaluation.events(run["session_id"])
    cue, = [event for event in events if event["type"] == "likely_departure"]
    assert cue["provenance"] == "simulation"
    assert datetime.fromisoformat(cue["payload"]["expires_at"]) - datetime.fromisoformat(cue["received_at"]) == timedelta(seconds=20)
    snapshot = evaluation.get("/state")
    assert len(snapshot["tasks"]) == expected_count
    assert [decision["choice"] for decision in snapshot["decisions"]] == [choice]
    assert run["real_onset_delivery_status"] == "unverified"
    if expected_count:
        assignment, = [event for event in events if event["type"] == "task_assigned"]
        assert datetime.fromisoformat(assignment["committed_at"]) < datetime.fromisoformat(cue["payload"]["expires_at"])
        task, = snapshot["tasks"]
        assert (task["task_type"], task["status"], task["verification"]) == ("readiness_check", "completed", None)
        assert task["physical_outcome"]["status"] == "resolved"
        assert task["physical_outcome"]["provenance"] == "simulation"
        assert snapshot["staff"][0]["eligible_for_new_task"]
    else:
        assert snapshot["candidates"] == []
        assert run["fixture_cue_to_actionable_api_ms"] is None


@pytest.mark.parametrize("blocker", ["expired", "frozen", "ended", "guest_returned"])
def test_t1_cannot_assign_after_expiry_or_invalidation(evaluation, blocker):
    rejected = []

    def dispatch_at_boundary(step, result):
        body = step["body"]
        if body.get("kind") != "likely_departure":
            return
        snapshot = evaluation.get("/state")
        session = snapshot["session_id"]
        incident = result["incident_id"]
        table = body["table_id"]
        evidence = body["evidence_id"]
        deps = {"table_rev": {table: by_table(snapshot, table)["table_rev"]}}
        evaluation.post("/decisions", session_id=session, decision_id="dec_eval_check", kind="timed_check",
                        choice="check_readiness", status="ok", reason="Check fixture departure",
                        model_output={"source": "fixture_agent_stub"}, evidence_ids=[evidence], incident_id=incident,
                        inputs_digest="sha256:" + "0" * 64, depends_on=deps, decided_at=evaluation.clock().isoformat())
        if blocker == "expired":
            for source_time in range(9, 14):
                evaluation.clock.now += timedelta(seconds=4)
                evaluation.post("/observations", session_id=session, **FIXTURE, kind="heartbeat", segment_id="seg_1",
                                video_time_s=source_time, frame_index=source_time * 30, playback="playing", playback_speed=0.25)
        elif blocker == "frozen":
            evaluation.clock.now += timedelta(seconds=5)
        elif blocker == "ended":
            evaluation.post("/observations", session_id=session, **FIXTURE, kind="heartbeat", segment_id="seg_1",
                            video_time_s=8, frame_index=240, playback="ended", playback_speed=1)
        else:
            returned = {"evidence_id": "evd_ffffffffffffffff", "table_id": table, "video_time_s": 9,
                        "frame_index": 270, "camera_id": "cam_oshxona_1", "segment_id": "seg_1", "source_kind": "fixture_script"}
            files = render_evidence(evaluation.evidence_root, "t1-return", session, evaluation.get("/venue"), returned)
            evaluation.post("/evidence", session_id=session, **FIXTURE, **returned, files=files)
            evaluation.post("/observations", session_id=session, **FIXTURE, kind="likely_departure_invalidated",
                            table_id=table, video_time_s=9, reason="guest_returned", observation_id="obs_eval_return",
                            invalidates_observation_id=body["observation_id"], evidence_id=returned["evidence_id"])
        response = evaluation.post("/actions", expected_status=422, session_id=session, proposal_id="prop_eval_check",
                                   decision_id="dec_eval_check", incident_id=incident, task_type="readiness_check",
                                   table_id=table, reason="Check after cue", evidence_ids=[evidence], depends_on=deps,
                                   expected_outcome={"readiness": "ready"}, assignee_staff_id="stf_aisha")
        expected = "expired" if blocker == "expired" else "invalidated"
        assert expected in response["reasons"]
        state = evaluation.get("/state")
        assert state["incidents"][0]["status"] == expected
        assert state["candidates"] == state["tasks"] == []
        if blocker == "expired":
            assert state["feed"]["status"] == "playing"
        rejected.append(expected)

    # EOF forbids further observations. Run only the common world inputs through the cue for these cases.
    scenario = json.loads((ROOT / "fixtures/t1.json").read_text())
    scenario["steps"] = scenario["steps"][:next(index + 1 for index, step in enumerate(scenario["steps"])
                                             if step["body"].get("kind") == "likely_departure")]
    prefix = evaluation.evidence_root.parent / "t1-prefix.json"
    prefix.write_text(json.dumps(scenario))
    play_fixture(evaluation.client, prefix, evidence_root=evaluation.evidence_root, on_step=dispatch_at_boundary,
                 clock=evaluation.clock)
    assert len(rejected) == 1


def test_replay_new_session_resets_state_and_rejects_old_session_inputs(evaluation):
    base = {"venue_id": "venue_oshxona", "mode": "replay", "label": "Part A evaluation", "initial_dispatch_hold": True}
    r1 = evaluation.post("/sessions", expected_status=201, replay_id="oshxona_202812", **base)["session_id"]
    layout = evaluation.get("/venue")
    assert layout["camera"]["readiness_mode"] == "off"
    sample = {"kind": "table_observation", "table_id": "tbl_02", "occupancy": "vacant", "readiness": "ready",
              "occupant_count": 0, "reason": "tabletop_clear", "confidence": 0.95, "video_time_s": 10, "frame_index": 300}
    evaluation.post("/observations", session_id=r1, **OBSERVED, **sample)
    assert by_table(evaluation.get("/state"), "tbl_02")["readiness"] == "unknown"
    r1b = evaluation.post("/sessions", expected_status=201, replay_id="oshxona_202702", **base)["session_id"]
    state = evaluation.get("/state")
    assert r1b != r1 and evaluation.get("/venue") == layout
    assert (state["session_id"], state["replay_id"], state["video_time_s"]) == (r1b, "oshxona_202702", 0)
    assert all(table["occupancy"] == "unknown" and table["evidence_id"] is None for table in state["tables"])
    assert evaluation.post("/observations", expected_status=409, session_id=r1, **OBSERVED, **sample)["error"] == "wrong_session"
    assert evaluation.client.get("/events", params={"session_id": r1}).status_code == 409
    assert "simulation_not_allowed" in evaluation.post("/observations", expected_status=422, session_id=r1b,
                                                       **FIXTURE, **sample)["reasons"]


def test_stabiliser_uses_source_time_for_occupancy_departure_and_vacancy():
    wall_time = datetime(2026, 12, 5, 4, tzinfo=UTC)
    stabiliser = TableStabilizer(WorkerSettings())
    seated = TableReading(seated=True, confidence=0.95, seated_tracks=frozenset({1}))
    empty = TableReading(seated=False, confidence=0.95, complete_departure=True)
    for tick in range(20):
        assert stabiliser.sample(tick / 4, seated, wall_time) == []
    occupied, = stabiliser.sample(5, seated, wall_time)
    assert (occupied["occupancy"], occupied["occupant_count"]) == ("occupied", None)
    changes = [(tick / 4, result) for tick in range(21, 62) for result in stabiliser.sample(tick / 4, empty, wall_time)]
    assert [(source, result["kind"]) for source, result in changes] == [(6.25, "likely_departure"), (15.25, "table_observation")]
    vacant = changes[-1][1]
    assert (vacant["occupancy"], vacant["occupant_count"], vacant["readiness"]) == ("vacant", 0, "unknown")


def test_v08_snapshot_examples_match_layout_and_resolve_links():
    document = (ROOT / "docs/05-shared-contract-draft.md").read_text()
    layout = json.loads(re.search(r"```json\n(.*?)\n```", document.split("## 4.")[1], re.S)[1])
    examples = document.split("### Snapshot examples", 1)[1].split("### Events", 1)[0]
    replay, replay_evidence, fixture, fixture_evidence = map(json.loads, re.findall(r"```json\n(.*?)\n```", examples, re.S))
    assert (replay["mode"], replay["replay_id"], fixture["mode"], fixture["replay_id"]) == ("replay", "oshxona_202812", "fixture", None)
    for snapshot, resources in ((replay, [replay_evidence]), (fixture, fixture_evidence)):
        fields = ("table_id", "capacity", "monitored")
        assert [tuple(table[field] for field in fields) for table in snapshot["tables"]] == [
            tuple(table[field] for field in fields) for table in layout["tables"]
        ]
        evidence = {item["evidence_id"]: item for item in resources}
        candidates = {item["candidate_id"] for item in snapshot["candidates"]}
        incidents = {item["incident_id"] for item in snapshot["incidents"]}
        tasks = {item["task_id"] for item in snapshot["tasks"]}
        for table in snapshot["tables"]:
            assert set(table["open_candidate_ids"]) <= candidates
            assert set(table["open_incident_ids"]) <= incidents
            assert set(table["open_task_ids"]) <= tasks
            if table["evidence_id"]:
                ref = evidence[table["evidence_id"]]
                assert (ref["table_id"], ref["video_time_s"]) == (table["table_id"], table["last_reliable_video_s"])
        if ranking := snapshot["ranking"]:
            assert ranking["candidate_ids"] == [item["candidate_id"] for item in ranking["items"]]
            assert set(ranking["candidate_ids"]) == {item["candidate_id"] for item in snapshot["candidates"] if item["status"] == "pending"}

    f1, f1b = [json.loads((ROOT / "fixtures" / f"{name}.json").read_text())["steps"] for name in ("f1", "f1b")]
    for left, right in zip(f1, f1b, strict=True):
        if left["body"].get("kind") == "table_observation" and left["body"]["table_id"] == "tbl_03":
            assert left["body"]["readiness"] == "unknown"
            assert right["body"] == {**left["body"], "readiness": "ready", "reason": "tabletop_clear"}
        else:
            assert left == right
    for table in fixture["tables"]:
        matching = [step["body"] for step in f1 if step["body"].get("kind") == "table_observation"
                    and step["body"]["table_id"] == table["table_id"]
                    and step["body"]["video_time_s"] <= fixture["video_time_s"]]
        observed_since = next(reading["video_time_s"] for reading in matching
                              if (reading["occupancy"], reading["readiness"]) == (table["occupancy"], table["readiness"]))
        assert observed_since == table["state_since_video_s"]
        assert matching[-1]["video_time_s"] == table["last_reliable_video_s"]
