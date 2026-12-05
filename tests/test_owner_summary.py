from datetime import UTC, datetime

import pytest
from fastapi.testclient import TestClient

from floormind.api import create_app
from floormind.fixtures import play_fixture


@pytest.fixture
def fixture_api(tmp_path):
    evidence_root = tmp_path / "evidence"
    app = create_app(
        tmp_path / "state.sqlite3",
        clock=lambda: datetime(2026, 12, 5, 4, tzinfo=UTC),
        evidence_root=evidence_root,
    )
    with TestClient(app) as client:
        yield client, evidence_root


def publish(client, session_id, command_id, summary):
    return client.post("/owner/summary", json={
        "session_id": session_id,
        "command_id": command_id,
        **summary,
    })


def test_history_publisher_metadata_is_lifted_without_extending_coverage(fixture_api):
    client, evidence_root = fixture_api
    run = play_fixture(client, "f0", evidence_root=evidence_root)
    evidence_id = client.get("/state").json()["tables"][1]["evidence_id"]
    original = {
        "summary_id": "own_history", "status": "available", "window": {"from_video_s": 0, "to_video_s": 24},
        "coverage": {"unit": "source_seconds", "denominator_s": 24, "known_s": 8, "unknown_s": 16,
                     "sample_size": 3, "sources": ["host", "simulation"]},
        "constraints": [{"kind": "ready_not_seated", "evidence_ids": [evidence_id], "observed_delay_s": 8}],
        "next_action": "Check the wait before seating.",
    }
    broken = {**original, "coverage": {**original["coverage"], "unknown_s": 0}}
    assert publish(client, run.session_id, "cmd_bad_coverage", broken).json()["reasons"] == ["invalid_summary_coverage"]
    assert client.get("/state").json()["owner_summary"] == {"status": "unavailable"}
    assert publish(client, run.session_id, "cmd_valid_coverage", original).status_code == 200
    assert client.get("/state").json()["owner_summary"] == {
        **original, "source": "host, simulation", "sample_size": 3, "evidence_ids": [evidence_id],
    }


def test_publishes_an_available_summary_and_records_a_non_operational_event(fixture_api):
    client, evidence_root = fixture_api
    run = play_fixture(client, "f0", evidence_root=evidence_root)
    before = client.get("/state").json()
    events = client.get("/events", params={"session_id": run.session_id}).json()
    ready = next(event for event in events["events"]
                 if event["type"] == "table_state_changed" and event["payload"]["readiness"] == "ready")
    evidence_id = ready["payload"]["evidence_id"]
    summary = {
        "summary_id": "sum_f0_ready",
        "status": "available",
        "source": "fixture_agent_stub",
        "window": {"from_video_s": 0, "to_video_s": 8},
        "sample_size": 1,
        "coverage": {"observed_s": 8, "unknown_s": 0, "overlap_s": 0, "limits": ["One table"]},
        "evidence_ids": [evidence_id],
        "constraints": [{"kind": "ready_not_seated", "evidence_ids": [evidence_id], "observed_delay_s": 8}],
        "next_action": "Check whether the waiting-party history accounts for this interval.",
        "value_scenario": {"inputs": {"turns": 1}, "assumptions": ["Illustrative"], "estimate": None},
    }

    response = publish(client, run.session_id, "cmd_available", summary)
    assert response.status_code == 200, response.json()
    snapshot = client.get("/state").json()
    assert response.json() == {"summary_id": "sum_f0_ready", "revision": before["revision"] + 1}
    assert snapshot["owner_summary"] == summary
    assert {key: snapshot[key] for key in ("ranking", "stamps", "candidates", "tasks")} == {
        key: before[key] for key in ("ranking", "stamps", "candidates", "tasks")
    }
    params = {"session_id": run.session_id, "after": events["next_cursor"]}
    recorded = client.get("/events", params=params).json()["events"]
    assert [(event["type"], event["actor"], event["provenance"], event["payload"]) for event in recorded] == [
        ("owner_summary_recorded", "agent", "inferred", summary),
    ]
    assert publish(client, run.session_id, "cmd_available", summary).json() == response.json()
    assert client.get("/events", params=params).json()["events"] == recorded


def test_keeps_the_evidence_and_limits_of_an_insufficient_summary(fixture_api):
    client, evidence_root = fixture_api
    run = play_fixture(client, "f0", evidence_root=evidence_root)
    events = client.get("/events", params={"session_id": run.session_id}).json()["events"]
    blocked = next(event for event in events
                   if event["type"] == "table_state_changed" and event["payload"]["reason"] == "view_blocked")
    evidence_id = blocked["payload"]["evidence_id"]
    insufficient = {
        "summary_id": "sum_f0_blocked",
        "status": "insufficient_evidence",
        "source": "fixture_agent_stub",
        "window": {"from_video_s": 8, "to_video_s": 16},
        "sample_size": 0,
        "coverage": {
            "observed_s": 0, "unknown_s": 8, "overlap_s": 0,
            "limits": ["The camera view was blocked throughout this interval."],
        },
        "evidence_ids": [evidence_id],
        "constraints": [{"kind": "insufficient_evidence", "evidence_ids": [evidence_id]}],
        "next_action": "Collect a usable tabletop view.",
    }

    response = publish(client, run.session_id, "cmd_insufficient", insufficient)
    assert response.status_code == 200, response.json()
    assert client.get("/state").json()["owner_summary"] == insufficient
    assert client.get(f"/evidence/{evidence_id}").json()["session_id"] == run.session_id


def test_unavailable_summary_replaces_the_latest_and_resets_with_the_session(fixture_api):
    client, evidence_root = fixture_api
    run = play_fixture(client, "f0", evidence_root=evidence_root)
    evidence_id = "evd_0000000000000002"
    insufficient = {
        "summary_id": "sum_f0_partial",
        "status": "insufficient_evidence",
        "source": "fixture_agent_stub",
        "window": {"from_video_s": 8, "to_video_s": 16},
        "sample_size": 0,
        "coverage": {"unknown_s": 8},
        "evidence_ids": [evidence_id],
        "constraints": [],
        "next_action": None,
    }
    assert publish(client, run.session_id, "cmd_partial", insufficient).status_code == 200
    unavailable = {
        "summary_id": "sum_f0_unavailable",
        "status": "unavailable",
        "source": "fixture_agent_stub",
        "coverage": {"limits": ["The upstream summary worker is offline."]},
    }
    response = publish(client, run.session_id, "cmd_unavailable", unavailable)
    assert response.status_code == 200, response.json()
    assert client.get("/state").json()["owner_summary"] == unavailable
    retry = publish(client, run.session_id, "cmd_partial", insufficient)
    assert retry.status_code == 200
    assert client.get("/state").json()["owner_summary"] == unavailable

    reset = client.post("/sessions", json={
        "command_id": "cmd_new_session",
        "venue_id": "venue_oshxona",
        "mode": "fixture",
        "label": "New O1 session",
        "initial_dispatch_hold": True,
    })
    assert reset.status_code == 201, reset.json()
    assert client.get("/state").json()["owner_summary"] == {"status": "unavailable"}
    stale = publish(client, run.session_id, "cmd_old_session", insufficient)
    assert stale.status_code == 409
    wrong_evidence = publish(client, reset.json()["session_id"], "cmd_wrong_evidence", insufficient)
    assert wrong_evidence.status_code == 422
    assert wrong_evidence.json()["reasons"] == ["unknown_evidence"]
    assert client.get("/state").json()["owner_summary"] == {"status": "unavailable"}
