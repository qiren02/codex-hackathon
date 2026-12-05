"""Commit neutral readiness checks through the shared task lifecycle."""

from .decisions import dependencies_match, description, evidence_ids_valid
from .departure import incident_for, maintain_cues, observe_cue
from .operations import call_policy
from .state import Rejected
from .task_lifecycle import (
    BLOCKED_VIEW, assignment_staff, commit_assignment, current_evidence, decision_for, duplicate_work,
    record_candidate,
)

CHECK = "readiness_check"


def check_evidence(tx, table, incident):
    if table["stale"] or table["reason"] in BLOCKED_VIEW:
        raise Rejected("evidence_not_current")
    if (table["readiness"] == "ready" or table["occupancy"] == "unknown"
            or (incident is None and (table["occupancy"], table["readiness"]) != ("vacant", "unknown"))):
        raise Rejected("obsolete")
    ref = incident["evidence_id"] if incident else table["evidence_id"]
    evidence = current_evidence(tx, ref, table["table_id"])
    if evidence is None:
        raise Rejected("evidence_not_current")
    return evidence


def propose_check(tx, body, policy):
    decision = decision_for(tx, body.get("decision_id"))
    table = tx.table(body.get("table_id"))
    table_id = table["table_id"]
    if decision["kind"] != "timed_check" or decision.get("choice") != "check_readiness":
        raise Rejected("decision_not_actionable")
    incident_id = body.get("incident_id", decision.get("incident_id"))
    if incident_id != decision.get("incident_id"):
        raise Rejected("invalid_incident")
    incident = incident_for(tx, incident_id, table_id)
    if decision["status"] != "ok":
        raise Rejected("decision_not_actionable")
    if duplicate_work(tx, table_id, CHECK):
        raise Rejected("duplicate_task")
    evidence = check_evidence(tx, table, incident)
    refs = body.get("evidence_ids")
    if (not description(body.get("reason")) or not evidence_ids_valid(tx, refs, table_id)
            or body.get("expected_outcome") != {"readiness": "ready"}):
        raise Rejected("invalid_proposal")
    if evidence["evidence_id"] not in refs or evidence["evidence_id"] not in decision["evidence_ids"]:
        raise Rejected("evidence_not_current")
    depends_on = body.get("depends_on")
    if depends_on != decision.get("depends_on") or not dependencies_match(
        tx, depends_on, {table_id}, contextual=incident is None,
    ):
        raise Rejected("stale_decision")
    call_policy(tx, policy, "can_propose", task_type=CHECK, table=table, incident=incident, evidence=evidence)
    hold_reason = "dispatch_held" if tx.state["dispatch_hold"]["hold"] else None
    candidate = record_candidate(tx, {**body, "incident_id": incident_id}, hold_reason=hold_reason)
    staff_id = body.get("assignee_staff_id")
    if staff_id is not None and hold_reason is None:
        return assign_check(tx, candidate, decision, staff_id, policy, table, incident, evidence)
    decision["commit_result"] = "pending"
    return {"result": "pending", "candidate_id": candidate["candidate_id"], "task_id": None,
            "hold_reason": hold_reason}


def assign_check(tx, candidate, decision, staff_id, policy, table, incident, evidence):
    staff = assignment_staff(tx, staff_id)
    call_policy(tx, policy, "can_assign", task_type=CHECK, candidate=candidate, decision=decision,
                table=table, incident=incident, evidence=evidence, staff=staff)
    return commit_assignment(tx, candidate, decision, staff, evidence)


def register_timed_readiness(app, policy):
    app.state.observation_handlers.update({
        "likely_departure": observe_cue,
        "likely_departure_invalidated": observe_cue,
    })
    app.state.timed_handlers["propose"] = lambda tx, body: propose_check(tx, body, policy)
    app.state.world_hooks.append(maintain_cues)
