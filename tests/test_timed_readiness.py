import json
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import datetime, timedelta
from pathlib import Path
from threading import Event
from time import monotonic
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from floormind.api import create_app
from test_fixture_api import wall_clock  # pytest fixture
from test_ranked_clearing import Service


@pytest.fixture
def service(tmp_path, wall_clock):
    root = tmp_path / "evidence"
    with TestClient(create_app(tmp_path / "state.sqlite3", clock=wall_clock, evidence_root=root)) as client:
        yield Service(client, root)


TABLE = "tbl_01"
STAFF = "stf_aisha"


def prepare_fixture_cue(service):
    service.start(initial_dispatch_hold=False)
    service.write("/staff/checkins", staff_id=STAFF, name="Aisha", role="server", status="in")
    occupied = service.evidence(TABLE, 5)
    service.write("/observations", actor="fixture", provenance="simulation", kind="table_observation",
                  table_id=TABLE, video_time_s=5, evidence_id=occupied, occupancy="occupied",
                  occupant_count=2, readiness=None, confidence=0.95, reason="seated_person_5s")
    evidence_id = service.evidence(TABLE, 7)
    body = {
        "actor": "fixture", "provenance": "simulation", "kind": "likely_departure",
        "observation_id": "obs_departure", "evidence_id": evidence_id, "table_id": TABLE,
        "video_time_s": 7, "cue_started_at": "2026-12-05T03:59:59Z", "visibility": "usable",
        "confidence": 0.95, "detections": {"complete_departure": True, "seated_remaining": 0},
    }
    return body


def start_cue(service):
    body = prepare_fixture_cue(service)
    return service.write("/observations", **body), body


REPLAY_TABLE = "tbl_02"


def prepare_replay_cue(service, *, timings=None):
    service.start(mode="replay", replay_id="oshxona_202812", initial_dispatch_hold=False)
    service.write("/staff/checkins", staff_id=STAFF, name="Aisha", role="server", status="in")
    occupied = service.evidence(REPLAY_TABLE, 5, source_kind="camera_real")
    source = {"actor": "perception", "provenance": "observed", "table_id": REPLAY_TABLE}
    service.write("/observations", **source, kind="table_observation", video_time_s=5,
                  evidence_id=occupied, occupancy="occupied", occupant_count=2, readiness=None,
                  confidence=0.95, reason="seated_person_5s", **({"timings": timings} if timings else {}))
    evidence = service.evidence(REPLAY_TABLE, 7, source_kind="camera_real")
    return {**source, "kind": "likely_departure", "observation_id": "obs_departure", "evidence_id": evidence,
            "video_time_s": 7, "cue_started_at": "2026-12-05T03:59:59Z", "visibility": "usable",
            "confidence": 0.95, "detections": {"complete_departure": True, "seated_remaining": 0}}


def timed_decision(service, cue, body, *, choice="check_readiness", decision_id=None, status="ok"):
    decision_id = decision_id or f"dec_{uuid4().hex}"
    table = body["table_id"]
    deps = service.deps(table)
    if cue["incident_id"] is not None:
        deps = {"table_rev": deps["table_rev"]}
    service.decision(decision_id, deps, kind="timed_check", choice=choice, status=status,
                     incident_id=cue["incident_id"], evidence_ids=[body["evidence_id"]])
    return {"proposal_id": f"prop_{uuid4().hex}", "task_type": "readiness_check", "table_id": table,
            "incident_id": cue["incident_id"], "decision_id": decision_id, "depends_on": deps,
            "reason": "Check table readiness", "evidence_ids": [body["evidence_id"]],
            "expected_outcome": {"readiness": "ready"}, "assignee_staff_id": STAFF}


def events(service):
    return service.client.get("/events", params={"session_id": service.session_id}).json()["events"]


def test_cue_opens_once_and_assigns_one_neutral_check_before_stabilized_vacancy(service):
    cue, body = start_cue(service)
    assert service.write("/observations", **body) == cue
    assert cue["status"] == "open"
    assert service.state()["tables"][0]["occupancy"] == "occupied"
    action = timed_decision(service, cue, body)
    assigned = service.write("/actions", **action)
    assert service.write("/actions", **action) == assigned
    snapshot = service.state()
    assert assigned["result"] == "assigned"
    task, = snapshot["tasks"]
    assert (task["status"], task["assignee_staff_id"], task["verification"], task["provenance"]) == (
        "assigned", STAFF, None, "simulation",
    )
    assert task["physical_outcome"]["status"] == "pending"
    assert snapshot["candidates"][0]["task_id"] == task["task_id"]
    cue_event, = [event for event in events(service) if event["type"] == "likely_departure"]
    assignment, = [event for event in events(service) if event["type"] == "task_assigned"]
    deadline = datetime.fromisoformat(cue["expires_at"])
    assert deadline - datetime.fromisoformat(cue_event["received_at"]) == timedelta(seconds=20)
    assert datetime.fromisoformat(assignment["committed_at"]) < deadline
    assert service.write("/actions", expected=422, **{**action, "proposal_id": "prop_duplicate"})["reasons"] == ["duplicate_task"]


@pytest.mark.parametrize("resolve", [True, False])
def test_staff_completion_releases_staff_before_physical_outcome(service, resolve):
    cue, body = start_cue(service)
    assigned = service.write("/actions", **timed_decision(service, cue, body))
    task_id = assigned["task_id"]
    service.write(f"/tasks/{task_id}/ack", staff_id=STAFF)
    report = service.write(f"/tasks/{task_id}/report-done", staff_id=STAFF, outcome="table_ready")
    assert report["status"] == "completed"
    completed = service.state()
    assert completed["tasks"][0]["physical_outcome"]["status"] == "pending"
    assert completed["staff"][0]["committed_task_id"] is None
    assert completed["staff"][0]["eligible_for_new_task"] is True
    assert completed["tables"][0]["open_task_ids"] == []
    assert completed["incidents"][0]["status"] == "closed"
    if resolve:
        service.write(f"/tasks/{task_id}/resolve", expected=422, evidence_id=body["evidence_id"])
        service.table(TABLE, 16, "ready")
        ready = service.table(TABLE, 17, "ready")
        refresh = next(event["payload"]["table"] for event in events(service)
                       if event["type"] == "table_evidence_refreshed" and event["payload"]["evidence_id"] == ready)
        assert (refresh["occupancy"], refresh["readiness"], refresh["capacity"], refresh["last_reliable_video_s"]) == (
            "vacant", "ready", 2, 17,
        )
        result = service.write(f"/tasks/{task_id}/resolve", evidence_id=ready)
        assert (result["physical_outcome"]["status"], result["physical_outcome"]["evidence_id"]) == ("resolved", ready)
    else:
        result = service.write(f"/tasks/{task_id}/unresolve", reason="No qualifying physical evidence")
        assert (result["physical_outcome"]["status"], result["physical_outcome"]["evidence_id"]) == ("unresolved", None)
    assert result["physical_outcome"]["provenance"] == "simulation"
    assert result["status"] == "completed"
    assert service.state()["staff"] == completed["staff"]
    assert service.state()["stamps"]["staff_rev"] == completed["stamps"]["staff_rev"]
    assert [event["type"] for event in events(service) if event["type"].startswith("task_")] == [
        "task_assigned", "task_acknowledged", "task_reported_done", "task_completed", "task_outcome_updated",
    ]


@pytest.mark.parametrize("choice", ["check_readiness", "wait"])
def test_matched_timed_fixtures_capture_api_delivery_separately_from_real_onset(service, wall_clock, choice):
    from floormind.timed_demo import run_timed_fixture

    run = run_timed_fixture(service.client, choice, evidence_root=service.evidence_root, clock=wall_clock)
    service.session_id = run["session_id"]
    snapshot = service.state()
    assert run["real_onset_delivery_status"] == "unverified"
    assert run["assignment_validity_s"] == 20
    assert run["real_onset_to_actionable_target_s"] == 3
    assert run["provenance"] == "simulation"
    assert snapshot["decisions"][0]["choice"] == choice
    if choice == "wait":
        assert not snapshot["tasks"] and not snapshot["candidates"]
        assert run["fixture_cue_to_actionable_api_ms"] is None
    else:
        assert len(snapshot["tasks"]) == 1
        assert snapshot["tasks"][0]["status"] == "completed"
        assert snapshot["tasks"][0]["physical_outcome"]["status"] == "resolved"
        assert run["fixture_cue_to_actionable_api_ms"] == 0
        assert run["fixture_wall_times"]["first_actionable_api_sample_at"] is not None


def heartbeat(service, video_time, *, speed=1, playback="playing"):
    service.write("/observations", actor="fixture", provenance="simulation", kind="heartbeat",
                  segment_id="seg_1", frame_index=video_time * 30, video_time_s=video_time,
                  playback=playback, playback_speed=speed)


def test_wait_decision_cannot_be_used_to_propose_work(service):
    cue, body = start_cue(service)
    action = timed_decision(service, cue, body, choice="wait")
    answer = service.write("/actions", expected=422, **action)
    assert answer["reasons"] == ["decision_not_actionable"]
    assert service.state()["candidates"] == service.state()["tasks"] == []
    decision, = service.state()["decisions"]
    assert (decision["choice"], decision["commit_result"]) == ("wait", None)
    assert next(event for event in events(service) if event["type"] == "decision_recorded")["provenance"] == "inferred"


def test_deadline_marks_late_answer_and_refuses_the_commit_with_fresh_source_evidence(service, wall_clock):
    cue, body = start_cue(service)
    for video_time in range(8, 13):
        wall_clock.advance(4)
        heartbeat(service, video_time, speed=0.25)
    action = timed_decision(service, cue, body)
    assert service.write("/actions", expected=422, **action)["reasons"] == ["expired"]
    state = service.state()
    assert state["feed"]["status"] == "playing"
    assert len([event for event in events(service) if event["type"] == "incident_expired"]) == 1
    assert state["decisions"][0]["status"] == "late"
    assert state["candidates"] == state["tasks"] == []


@pytest.mark.parametrize("reason", ["guest_returned", "view_blocked", "paused"])
def test_return_or_view_loss_invalidates_without_stabilized_occupancy_change(service, reason):
    cue, body = start_cue(service)
    action = timed_decision(service, cue, body)
    if reason == "paused":
        heartbeat(service, 8, playback="paused")
    else:
        invalidates = {
            "kind": "likely_departure_invalidated", "actor": "fixture", "provenance": "simulation",
            "table_id": TABLE, "observation_id": "obs_invalidate", "invalidates_observation_id": body["observation_id"],
            "reason": reason, "video_time_s": 8, "evidence_id": service.evidence(TABLE, 8),
        }
        assert service.write("/observations", **invalidates) == service.write("/observations", **invalidates)
    assert service.write("/actions", expected=422, **action)["reasons"] == ["invalidated"]
    state = service.state()
    assert state["tables"][0]["occupancy"] == "occupied"
    assert state["tasks"] == []
    invalidation, = [event for event in events(service) if event["type"] == "likely_departure_invalidated"]
    assert invalidation["payload"]["invalidates_observation_id"] == body["observation_id"]
    assert invalidation["payload"]["reason"] == reason


def test_confirmed_vacancy_keeps_cue_open_until_contradicted(service):
    cue, body = start_cue(service)
    service.table(TABLE, 16, "unknown")
    incident, = service.state()["incidents"]
    assert incident["status"] == "open"
    vacancy_event = next(event for event in events(service) if event["type"] == "table_state_changed"
                         and event["payload"]["occupancy"] == "vacant")
    assert incident["confirmed_vacancy_event_id"] == vacancy_event["event_id"]
    evidence = service.evidence(TABLE, 21)
    service.write("/observations", actor="fixture", provenance="simulation", kind="table_observation",
                  table_id=TABLE, video_time_s=21, evidence_id=evidence, occupancy="occupied",
                  occupant_count=1, readiness=None, confidence=0.95, reason="seated_person_5s")
    assert service.state()["incidents"][0]["status"] == "invalidated"
    assert service.write("/actions", expected=422, **timed_decision(service, cue, body))["reasons"] == ["invalidated"]


def test_hold_release_and_staff_eligibility_are_checked_at_assignment(service):
    cue, body = start_cue(service)
    action = timed_decision(service, cue, body)
    service.write("/dispatch/hold", hold=True, reason="Review before dispatch")
    pending = service.write("/actions", **action)
    assert (pending["result"], pending["hold_reason"]) == ("pending", "dispatch_held")
    assignment = f"/candidates/{pending['candidate_id']}/assign"
    request = {"decision_id": action["decision_id"], "depends_on": action["depends_on"], "staff_id": STAFF}
    assert service.write(assignment, expected=422, **request)["reasons"] == ["dispatch_held"]
    service.write("/dispatch/hold", hold=False, reason="Dispatch can resume")
    assert service.state()["tasks"] == []
    service.write(f"/staff/{STAFF}/availability", available=False)
    assert service.write(assignment, expected=422, **request)["reasons"] == ["staff_unavailable"]
    assert service.state()["tasks"] == []
    service.write(f"/staff/{STAFF}/availability", available=True)
    assert service.write(assignment, **request)["result"] == "assigned"


@pytest.mark.parametrize("delay,stage,expected", [(1, "policy", 200), (20, "policy", 422), (20, "commit", 422)])
def test_timed_assignment_checks_wall_deadline_after_policy(tmp_path, wall_clock, delay, stage, expected):
    class SlowPolicy:
        assigned = False

        def can_propose(self, context):
            return []

        def can_assign(self, context):
            if stage == "policy":
                wall_clock.advance(delay)
            self.assigned = True
            return []

    policy = SlowPolicy()

    def configure(app):
        def delay_after_policy(_tx):
            if policy.assigned:
                wall_clock.advance(delay)
                policy.assigned = False

        if stage == "commit":
            app.state.world_hooks.append(delay_after_policy)

    root = tmp_path / "evidence"
    app = create_app(":memory:", clock=wall_clock, evidence_root=root, operation_policy=policy, configure=configure)
    with TestClient(app) as client:
        replay = Service(client, root)
        body = prepare_replay_cue(replay)
        cue = replay.write("/observations", **body)
        action = timed_decision(replay, cue, body)
        received_at = wall_clock.now
        result = replay.write("/actions", expected=expected, **action)
        assert replay.write("/actions", expected=expected, **action) == result
        state = replay.state()
        log = events(replay)

    if expected == 422:
        assert result["reasons"] == ["expired"]
        assert not state["tasks"] and not state["candidates"]
        assert state["staff"][0]["committed_task_id"] is None
        assert state["decisions"][0]["commit_result"] is None
        assert state["incidents"][0]["status"] == "expired"
        assert not any(event["type"] in ("task_assigned", "candidate_proposed") for event in log)
        rejection, = [event for event in log if event["type"] == "proposal_rejected"]
        assert datetime.fromisoformat(rejection["received_at"]) == received_at
        assert datetime.fromisoformat(rejection["committed_at"]) == received_at + timedelta(seconds=delay)
    else:
        assert result["result"] == "assigned"
        assignment, = [event for event in log if event["type"] == "task_assigned"]
        assert datetime.fromisoformat(assignment["received_at"]) == received_at
        assert datetime.fromisoformat(assignment["committed_at"]) == received_at + timedelta(seconds=delay)
        assert assignment["payload"]["committed_at"] == assignment["committed_at"]
        assert datetime.fromisoformat(state["tasks"][0]["assigned_at"]) == received_at + timedelta(seconds=delay)


def prepare_almost_expired_action(service, wall_clock):
    cue, body = start_cue(service)
    for video_time in (8, 9):
        wall_clock.advance(7)
        heartbeat(service, video_time, speed=0.25)
    action = timed_decision(service, cue, body)
    wall_clock.advance(5.5)
    return action


def test_timed_assignment_cannot_commit_when_snapshot_write_consumes_deadline(tmp_path, wall_clock, monkeypatch):
    path = tmp_path / "state.sqlite3"
    root = tmp_path / "evidence"
    app = create_app(path, clock=wall_clock, evidence_root=root)
    with TestClient(app) as client:
        service = Service(client, root)
        action = prepare_almost_expired_action(service, wall_clock)
        received_at = wall_clock.now

        open_db = app.state.store.open

        def open_with_test_clock():
            db = open_db()
            db.create_function("advance_clock", 1, wall_clock.advance)
            return db

        monkeypatch.setattr(app.state.store, "open", open_with_test_clock)
        with closing(open_with_test_clock()) as db:
            db.execute("""
                CREATE TRIGGER delay_assignment_snapshot AFTER UPDATE ON sessions
                WHEN json_array_length(json_extract(NEW.state, '$.tasks')) > 0
                BEGIN SELECT advance_clock(1); END
            """)

        request = {"command_id": "cmd_assignment", **action}
        result = service.write("/actions", expected=422, **request)
        assert result["reasons"] == ["expired"]
        assert service.write("/actions", expected=422, **request) == result
        assert service.write("/actions", expected=422, **action) == result
        snapshot = service.state()
        assert snapshot["revision"] == result["revision"]
        assert snapshot["feed"]["status"] == "playing"
        assert snapshot["incidents"][0]["status"] == "expired"
        assert snapshot["decisions"][0]["commit_result"] is None
        assert snapshot["candidates"] == snapshot["tasks"] == []
        assert snapshot["staff"][0]["committed_task_id"] is None
        relevant = [event for event in events(service) if event["type"] in (
            "incident_expired", "candidate_proposed", "task_assigned", "proposal_rejected",
        )]
        assert [event["type"] for event in relevant] == ["incident_expired", "proposal_rejected"]
        assert datetime.fromisoformat(relevant[-1]["received_at"]) == received_at
        assert datetime.fromisoformat(relevant[-1]["committed_at"]) == wall_clock.now


def test_timed_assignment_cannot_commit_after_waiting_for_sqlite_reader(tmp_path, wall_clock, monkeypatch):
    path = tmp_path / "state.sqlite3"
    root = tmp_path / "evidence"
    app = create_app(path, clock=wall_clock, evidence_root=root)
    with TestClient(app) as client:
        service = Service(client, root)
        action = prepare_almost_expired_action(service, wall_clock)
        writing = Event()
        open_db = app.state.store.open

        def observe_transaction_start(sql):
            if sql.startswith("BEGIN "):
                writing.set()

        def open_with_trace():
            db = open_db()
            db.set_trace_callback(observe_transaction_start)
            return db

        monkeypatch.setattr(app.state.store, "open", open_with_trace)
        with ThreadPoolExecutor(max_workers=1) as pool, closing(sqlite3.connect(path)) as reader:
            reader.execute("BEGIN")
            reader.execute("SELECT state FROM sessions").fetchall()
            request = {"command_id": "cmd_assignment", "session_id": service.session_id, **action}
            response = pool.submit(client.post, "/actions", json=request)
            try:
                assert writing.wait(timeout=5)
                with closing(sqlite3.connect(path, timeout=0)) as probe:
                    # A pending writer prevents new readers while it waits for the old reader.
                    wait_until = monotonic() + 5
                    while monotonic() < wait_until:
                        try:
                            probe.execute("SELECT state FROM sessions").fetchall()
                        except sqlite3.OperationalError as error:
                            assert error.sqlite_errorcode == sqlite3.SQLITE_BUSY
                            break
                    else:
                        pytest.fail("writer did not try to acquire the commit lock")
                wall_clock.advance(1)
            finally:
                reader.rollback()
            rejected = response.result(timeout=5)

        assert rejected.status_code == 422, rejected.json()
        assert rejected.json()["reasons"] == ["expired"]
        assert service.state()["tasks"] == []


@pytest.mark.parametrize("pending", [False, True])
def test_assignment_rechecks_feed_after_policy(tmp_path, wall_clock, pending):
    class SlowPolicy:
        def can_propose(self, context):
            return []

        def can_assign(self, context):
            wall_clock.advance(6)
            return []

    root = tmp_path / "evidence"
    app = create_app(tmp_path / "state.sqlite3", clock=wall_clock, evidence_root=root,
                     operation_policy=SlowPolicy())
    with TestClient(app) as client:
        service = Service(client, root)
        body = prepare_replay_cue(service)
        cue = service.write("/observations", **body)
        service.write("/observations", actor="perception", provenance="observed", kind="heartbeat",
                      segment_id="seg_1", frame_index=240, video_time_s=8, playback="playing", playback_speed=1)
        action = timed_decision(service, cue, body)
        route = "/actions"
        if pending:
            del action["assignee_staff_id"]
            candidate = service.write(route, **action)
            route = f"/candidates/{candidate['candidate_id']}/assign"
            action = {"decision_id": action["decision_id"], "depends_on": action["depends_on"], "staff_id": STAFF}

        request = {"command_id": "cmd_assignment", **action}
        result = service.write(route, expected=422, **request)
        assert result["reasons"] == ["invalidated"]
        assert service.write(route, expected=422, **request) == result
        snapshot = service.state()
        assert snapshot["revision"] == result["revision"]
        assert snapshot["feed"]["status"] == "frozen"
        assert snapshot["incidents"][0]["status"] == "invalidated"
        assert snapshot["tasks"] == []
        assert snapshot["staff"][0]["committed_task_id"] is None
        assert [candidate["status"] for candidate in snapshot["candidates"]] == (["cancelled"] if pending else [])
        rejection = "assign_rejected" if pending else "proposal_rejected"
        log = events(service)
        assert not any(event["type"] == "task_assigned" for event in log)
        assert [event["type"] for event in log if event["type"] in (
            "feed_status_changed", "likely_departure_invalidated", rejection,
        )] == ["feed_status_changed", "likely_departure_invalidated", rejection]


@pytest.mark.parametrize("task_type", ["readiness_check", "clear_table"])
def test_physical_resolution_cannot_commit_after_feed_freezes(tmp_path, wall_clock, task_type):
    class SlowPolicy:
        def can_propose(self, context):
            return []

        def can_assign(self, context):
            return []

        def can_resolve(self, context):
            wall_clock.advance(2)
            return []

    layout_file = Path(__file__).resolve().parents[1] / "venues" / "venue_oshxona.json"
    layout = json.loads(layout_file.read_text())
    layout["camera"]["readiness_mode"] = "detect"
    (tmp_path / layout_file.name).write_text(json.dumps(layout))
    root = tmp_path / "evidence"
    app = create_app(":memory:", venues_dir=tmp_path, clock=wall_clock, evidence_root=root,
                     operation_policy=SlowPolicy())
    with TestClient(app) as client:
        service = Service(client, root)
        body = prepare_replay_cue(service)

        def observe_vacant(video_time, readiness, reason):
            evidence = service.evidence(REPLAY_TABLE, video_time, source_kind="camera_real")
            service.write("/observations", actor="perception", provenance="observed", kind="table_observation",
                          table_id=REPLAY_TABLE, video_time_s=video_time, evidence_id=evidence,
                          occupancy="vacant", occupant_count=0, readiness=readiness, reason=reason, confidence=0.95)
            return evidence

        if task_type == "readiness_check":
            cue = service.write("/observations", **body)
            assigned = service.write("/actions", **timed_decision(service, cue, body))
        else:
            dirty = observe_vacant(8, "needs_clearing", "dishes_detected")
            candidate = service.propose(REPLAY_TABLE, dirty, 1)["candidate_id"]
            service.verify(candidate, REPLAY_TABLE, dirty, 1, origin="independent_runtime")
            service.rank([(candidate, "Clear the table", dirty)], "dec_assign", (REPLAY_TABLE,))
            assigned = service.assign(candidate, "dec_assign", service.deps(REPLAY_TABLE))
        task_path = f"/tasks/{assigned['task_id']}"
        report = service.write(f"{task_path}/report-done", staff_id=STAFF, outcome="done")
        ready = observe_vacant(9, "ready", "tabletop_clear")
        service.write("/observations", actor="perception", provenance="observed", kind="heartbeat",
                      segment_id="seg_1", frame_index=270, video_time_s=9, playback="playing", playback_speed=1)
        wall_clock.advance(4)
        assert service.state()["feed"]["status"] == "playing"

        request = {"command_id": "cmd_resolution", "evidence_id": ready}
        rejection = service.write(f"{task_path}/resolve", expected=422, **request)
        assert rejection["reasons"] == ["evidence_not_current"]
        assert service.write(f"{task_path}/resolve", expected=422, **request) == rejection
        snapshot = service.state()
        assert snapshot["revision"] == rejection["revision"]
        assert snapshot["feed"]["status"] == "frozen"
        task, = snapshot["tasks"]
        assert task["status"] == report["status"]
        assert task["physical_outcome"]["status"] == "pending"
        assert [event["type"] for event in events(service)][-3:] == [
            "feed_status_changed", "table_state_changed", "command_rejected",
        ]

        unresolved = service.write(f"{task_path}/unresolve", reason="Feed froze")
        assert unresolved["physical_outcome"]["status"] == "unresolved"


def test_readiness_off_preserves_known_tabletop_obstruction(tmp_path, wall_clock):
    class AllowReadinessPolicy:
        def can_propose(self, context):
            return []

        def can_assign(self, context):
            return []

    root = tmp_path / "evidence"
    app = create_app(tmp_path / "state.sqlite3", clock=wall_clock, evidence_root=root,
                     operation_policy=AllowReadinessPolicy())
    with TestClient(app) as client:
        service = Service(client, root)
        service.start(mode="replay", replay_id="oshxona_202812", initial_dispatch_hold=False)
        service.write("/staff/checkins", staff_id=STAFF, name="Aisha", role="server", status="in")
        observation = {"actor": "perception", "provenance": "observed", "kind": "table_observation",
                       "table_id": REPLAY_TABLE, "occupancy": "vacant", "occupant_count": 0,
                       "confidence": 0.95}
        evidence = service.evidence(REPLAY_TABLE, 12, source_kind="camera_real")
        service.write("/observations", **observation, video_time_s=12, evidence_id=evidence,
                      reason="tabletop_blocked", readiness="unknown")
        no_incident = {"incident_id": None}
        blocked = timed_decision(service, no_incident, {**observation, "evidence_id": evidence})
        assert service.write("/actions", expected=422, **blocked)["reasons"] == ["evidence_not_current"]
        snapshot = service.state()
        table = next(table for table in snapshot["tables"] if table["table_id"] == REPLAY_TABLE)
        assert (table["readiness"], table["reason"]) == ("unknown", "tabletop_blocked")
        assert snapshot["candidates"] == snapshot["tasks"] == []

        evidence = service.evidence(REPLAY_TABLE, 13, source_kind="camera_real")
        service.write("/observations", **observation, video_time_s=13, evidence_id=evidence,
                      reason="tabletop_clear", readiness="ready")
        cleared = service.state()
        table = next(table for table in cleared["tables"] if table["table_id"] == REPLAY_TABLE)
        assert (table["readiness"], table["reason"]) == ("unknown", "readiness_not_assessed")
        allowed = timed_decision(service, no_incident, {**observation, "evidence_id": evidence})
        assert service.write("/actions", **allowed)["result"] == "assigned"


@pytest.mark.parametrize("policy_result,reason", [
    ("ok", None), (["evidence_not_current"], "evidence_not_current"), ("OK", "policy_unavailable"),
])
def test_configured_policy_accepts_contract_success_or_rejection(tmp_path, wall_clock, policy_result, reason):
    class Policy:
        def can_propose(self, context):
            return policy_result

        def can_assign(self, context):
            return policy_result

    root = tmp_path / "evidence"
    app = create_app(tmp_path / "state.sqlite3", clock=wall_clock, evidence_root=root, operation_policy=Policy())
    with TestClient(app) as client:
        service = Service(client, root)
        body = prepare_replay_cue(service)
        cue = service.write("/observations", **body)
        action = timed_decision(service, cue, body)
        if reason:
            assert service.write("/actions", expected=422, **action)["reasons"] == [reason]
            assert service.state()["tasks"] == []
        else:
            assignment = service.write("/actions", **action)
            assert assignment["result"] == "assigned"
            assert service.state()["staff"][0]["committed_task_id"] == assignment["task_id"]


@pytest.mark.parametrize("detections", [
    {}, {"seated_remaining": 0}, {"complete_departure": True},
    {"complete_departure": False, "seated_remaining": 0},
    {"complete_departure": True, "seated_remaining": None},
    {"complete_departure": True, "seated_remaining": False},
])
def test_observed_cue_requires_explicit_complete_departure_and_zero_seated(service, detections):
    body = prepare_replay_cue(service)
    result = service.write("/observations", expected=422, **{**body, "detections": detections})
    assert result["reasons"] == ["invalid_departure_cue"]
    assert service.state()["incidents"] == []
    assert all(event["type"] != "likely_departure" for event in events(service))


@pytest.mark.parametrize("detections,expected", [
    ({}, 200), ({"complete_departure": None}, 422),
    ({"complete_departure": False}, 422), ({"seated_remaining": 1}, 422), ({"seated_remaining": None}, 422),
])
def test_scripted_fixture_cues_allow_omission_without_overriding_explicit_detections(service, detections, expected):
    body = prepare_fixture_cue(service)
    result = service.write("/observations", expected=expected, **{**body, "detections": detections})
    if expected == 200:
        assert result["status"] == "open"
        assert service.state()["incidents"][0]["provenance"] == "simulation"
    else:
        assert result["reasons"] == ["invalid_departure_cue"]
        assert service.state()["incidents"] == []


def test_worker_stage_timings_survive_in_observation_events(service):
    table_timings = {
        "frame_read_at": "2026-12-05T03:59:58.900Z",
        "detection_completed_at": "2026-12-05T03:59:58.950Z",
    }
    cue_timings = {
        "frame_read_at": "2026-12-05T03:59:59.900Z",
        "detection_completed_at": "2026-12-05T03:59:59.950Z",
        "cue_created_at": "2026-12-05T03:59:59.975Z",
    }
    body = prepare_replay_cue(service, timings=table_timings)
    service.write("/observations", **body, timings=cue_timings)

    relevant = {event["type"]: event["payload"] for event in events(service)}
    assert relevant["table_state_changed"]["timings"] == table_timings
    assert relevant["likely_departure"]["timings"] == cue_timings
