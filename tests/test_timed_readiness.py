from datetime import datetime, timedelta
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


def start_cue(service):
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
    return service.write("/observations", **body), body


def timed_decision(service, cue, body, *, choice="check_readiness", decision_id=None, status="ok"):
    decision_id = decision_id or f"dec_{uuid4().hex}"
    deps = {"table_rev": service.deps(TABLE)["table_rev"]}
    service.decision(decision_id, deps, kind="timed_check", choice=choice, status=status,
                     incident_id=cue["incident_id"], evidence_ids=[body["evidence_id"]])
    return {"proposal_id": f"prop_{uuid4().hex}", "task_type": "readiness_check", "table_id": TABLE,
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
        assert any(event["type"] == "table_evidence_refreshed" for event in events(service))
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
