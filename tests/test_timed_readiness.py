from datetime import datetime, timedelta
from uuid import uuid4

from test_ranked_clearing import service  # pytest fixture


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
        "video_time_s": 7, "cue_started_at": "2026-12-05T03:59:59Z", "visibility": "clear",
        "confidence": 0.95, "detections": {"seated_count": 0},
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
