"""Exercise T1 on labeled world inputs with a simulated Part C decision."""

import argparse
import hashlib
import json
from datetime import datetime
from pathlib import Path
from uuid import uuid4

import httpx

from .fixtures import play_fixture
from .state import timestamp, utc_now

ASSIGNEE = "stf_aisha"


def read_state(client):
    response = client.get("/state")
    response.raise_for_status()
    state = response.json()
    if state["mode"] != "fixture":
        raise ValueError("The T1 stub requires a fixture session")
    return state


def write(client, session_id, path, **body):
    response = client.post(path, json={"session_id": session_id, "command_id": f"cmd_{uuid4().hex}", **body})
    response.raise_for_status()
    return response.json()


def run_fixture_agent(client, state, cue, choice, wall_times, clock):
    """Send the structured decision and optional proposal, as Part C would."""
    session_id = state["session_id"]

    def send(path, **body):
        return write(client, session_id, path, **body)

    return send_fixture_decision(send, state, cue, choice, wall_times, clock)


def send_fixture_decision(send, state, cue, choice, wall_times, clock, *, reason=None):
    decision_id = f"dec_{uuid4().hex}"
    evidence_ids = [cue["evidence_id"]]
    table = next(item for item in state["tables"] if item["table_id"] == cue["table_id"])
    depends_on = {"table_rev": {table["table_id"]: table["table_rev"]}}
    selected_staff = next(item for item in state["staff"] if item["staff_id"] == ASSIGNEE)
    facts = {"incident": cue, "table": table, "staff": selected_staff, "dispatch_hold": state["dispatch_hold"]}
    digest = hashlib.sha256(json.dumps(facts, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    wall_times["decision_started_at"] = timestamp(clock())
    output = {"choice": choice, "source": "fixture_agent_stub"}
    if reason is None:
        reason = "Check after a simulated departure" if choice == "check_readiness" else "Wait in the matched simulation"
    wall_times["decision_finished_at"] = timestamp(clock())
    send("/decisions", decision_id=decision_id, kind="timed_check",
          choice=choice, model_output=output, reason=reason, evidence_ids=evidence_ids, depends_on=depends_on,
          incident_id=cue["incident_id"], status="ok", inputs_digest=f"sha256:{digest}",
          decided_at=wall_times["decision_finished_at"])
    if choice == "wait":
        return None
    result = send("/actions", proposal_id=f"prop_{uuid4().hex}",
                   incident_id=cue["incident_id"], decision_id=decision_id, task_type="readiness_check",
                   table_id=cue["table_id"], reason=reason, evidence_ids=evidence_ids, depends_on=depends_on,
                   expected_outcome={"readiness": "ready"}, assignee_staff_id=ASSIGNEE)
    if result["result"] != "assigned":
        raise ValueError(f"Expected a T1 assignment, received {result['result']}")
    return result["task_id"]


def run_timed_fixture(client, choice, *, evidence_root=None, step_delay=0, clock=utc_now):
    if choice not in ("check_readiness", "wait"):
        raise ValueError("Expected check_readiness or wait")
    task_id = None
    session_id = None
    wall_times = {key: None for key in (
        "cue_started_at", "cue_received_at", "decision_started_at", "decision_finished_at",
        "decision_received_at", "assignment_committed_at", "first_actionable_api_sample_at",
        "staff_report_committed_at", "physical_outcome_committed_at", "incident_expires_at",
    )}

    def on_step(step, response):
        nonlocal task_id, session_id
        if step["path"] != "/observations":
            return
        body = step["body"]
        if body["kind"] == "likely_departure":
            state = read_state(client)
            session_id = state["session_id"]
            cue = next(item for item in state["incidents"] if item["incident_id"] == response["incident_id"])
            wall_times.update(cue_started_at=cue["cue_started_at"], cue_received_at=cue["received_at"],
                              incident_expires_at=cue["expires_at"])
            task_id = run_fixture_agent(client, state, cue, choice, wall_times, clock)
            if task_id:
                visible = read_state(client)
                delivered_at = timestamp(clock())
                if not (any(task["task_id"] == task_id and task["status"] == "assigned"
                            and task["assignee_staff_id"] == ASSIGNEE for task in visible["tasks"])
                        and any(staff["staff_id"] == ASSIGNEE and staff["committed_task_id"] == task_id
                                for staff in visible["staff"])):
                    raise ValueError("The T1 assignment was missing from the staff API snapshot")
                wall_times["first_actionable_api_sample_at"] = delivered_at
                write(client, session_id, f"/tasks/{task_id}/ack", staff_id=ASSIGNEE)
                write(client, session_id, f"/tasks/{task_id}/report-done", staff_id=ASSIGNEE, outcome="table_ready")
        elif task_id and body["kind"] == "table_observation" and body["readiness"] == "ready":
            write(client, session_id, f"/tasks/{task_id}/resolve", evidence_id=body["evidence_id"])

    run = play_fixture(client, "t1", evidence_root=evidence_root, on_step=on_step, step_delay=step_delay, clock=clock)
    response = client.get("/events", params={"session_id": run.session_id})
    response.raise_for_status()
    event_times = {
        "decision_recorded": ("decision_received_at", "received_at"),
        "task_assigned": ("assignment_committed_at", "committed_at"),
        "task_reported_done": ("staff_report_committed_at", "committed_at"),
        "task_outcome_updated": ("physical_outcome_committed_at", "committed_at"),
    }
    for event in response.json()["events"]:
        if event["type"] in event_times:
            metric, source = event_times[event["type"]]
            wall_times[metric] = event[source]
    delivery = wall_times["first_actionable_api_sample_at"]
    cue_received = datetime.fromisoformat(wall_times["cue_received_at"])
    ttl = (datetime.fromisoformat(wall_times["incident_expires_at"]) - cue_received).total_seconds()
    latency_ms = None
    if delivery:
        latency_ms = round((datetime.fromisoformat(delivery) - cue_received).total_seconds() * 1000, 3)
    return {
        "session_id": run.session_id, "provenance": "simulation", "choice": choice, "task_id": task_id,
        "fixture_wall_times": wall_times, "assignment_validity_s": ttl,
        "fixture_cue_to_actionable_api_ms": latency_ms,
        "real_onset_to_actionable_target_s": 3, "real_onset_delivery_status": "unverified",
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--choice", choices=("check_readiness", "wait"), default="check_readiness")
    parser.add_argument("--base-url", default="http://127.0.0.1:8000")
    parser.add_argument("--evidence-root", type=Path)
    parser.add_argument("--step-delay", type=float, default=0.1)
    args = parser.parse_args()
    if args.step_delay < 0:
        parser.error("--step-delay must be nonnegative")
    with httpx.Client(base_url=args.base_url) as client:
        try:
            report = run_timed_fixture(client, args.choice, evidence_root=args.evidence_root, step_delay=args.step_delay)
        except (httpx.HTTPError, ValueError) as error:
            parser.exit(1, f"{error}\n")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
