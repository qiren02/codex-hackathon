"""Commit neutral readiness checks through the shared task lifecycle."""

from datetime import datetime

from .decisions import dependencies_match, description, evidence_ids_valid
from .departure import incident_for, maintain_cues, observe_cue, transition_cue
from .operations import call_policy, cancel_candidate
from .perception import BLOCKED_VIEW
from .state import Rejected
from .task_lifecycle import (
    assignment_staff, by_id, commit_assignment, current_evidence, decision_for, duplicate_work,
    outcome_evidence, physical_outcome, record_candidate, record_staff_report, remove_open_task,
    unresolved_physical_outcome,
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


def check_decision(tx, body, decision, table, incident, evidence):
    if decision["status"] != "ok":
        raise Rejected("decision_not_actionable")
    if evidence["evidence_id"] not in decision["evidence_ids"]:
        raise Rejected("evidence_not_current")
    depends_on = body.get("depends_on")
    if depends_on != decision.get("depends_on") or not dependencies_match(
        tx, depends_on, {table["table_id"]}, contextual=incident is None,
    ):
        raise Rejected("stale_decision")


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
    if duplicate_work(tx, table_id, CHECK):
        raise Rejected("duplicate_task")
    evidence = check_evidence(tx, table, incident)
    refs = body.get("evidence_ids")
    if (not description(body.get("reason")) or not evidence_ids_valid(tx, refs, table_id)
            or body.get("expected_outcome") != {"readiness": "ready"}):
        raise Rejected("invalid_proposal")
    if evidence["evidence_id"] not in refs:
        raise Rejected("evidence_not_current")
    check_decision(tx, body, decision, table, incident, evidence)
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
    if incident is not None:
        tx.assignment_deadline = datetime.fromisoformat(incident["expires_at"])
    assigned_at = tx.check_assignment_deadline()
    return commit_assignment(tx, candidate, decision, staff, evidence, assigned_at=assigned_at)


def assign_pending_check(tx, body, candidate, policy):
    if tx.state["dispatch_hold"]["hold"]:
        raise Rejected("dispatch_held")
    if candidate["status"] != "pending":
        raise Rejected("not_pending")
    table = tx.table(candidate["table_id"])
    table_id = table["table_id"]
    incident = incident_for(tx, candidate["incident_id"], table_id)
    evidence = check_evidence(tx, table, incident)
    if duplicate_work(tx, table_id, CHECK, exclude_candidate=candidate["candidate_id"]):
        raise Rejected("duplicate_task")
    decision = decision_for(tx, body.get("decision_id"))
    if (decision["kind"] != "timed_check" or decision.get("choice") != "check_readiness"
            or decision.get("incident_id") != candidate["incident_id"]):
        raise Rejected("decision_not_actionable")
    check_decision(tx, body, decision, table, incident, evidence)
    call_policy(tx, policy, "can_propose", task_type=CHECK, table=table, incident=incident, evidence=evidence)
    return assign_check(tx, candidate, decision, body.get("staff_id"), policy, table, incident, evidence)


def maintain_checks(tx, policy):
    maintain_cues(tx)
    for candidate in tx.state["candidates"]:
        if candidate["task_type"] != CHECK or candidate["status"] != "pending":
            continue
        table = tx.table(candidate["table_id"])
        try:
            incident = incident_for(tx, candidate["incident_id"], table["table_id"])
            evidence = check_evidence(tx, table, incident)
            call_policy(tx, policy, "can_propose", task_type=CHECK, table=table, incident=incident, evidence=evidence)
        except Rejected as error:
            cancel_candidate(tx, candidate, error.reasons[0])
            continue
        hold_reason = "dispatch_held" if tx.state["dispatch_hold"]["hold"] else None
        if candidate["hold_reason"] != hold_reason:
            candidate["hold_reason"] = hold_reason
            tx.bump("candidate_rev")


def report_check_done(tx, body, task):
    record_staff_report(tx, body, task, ("done", "table_ready", "table_not_ready"))
    task["status"] = "completed"
    tx.runtime.setdefault("check_report_video_s", {})[task["task_id"]] = tx.state["video_time_s"]
    remove_open_task(tx, task)
    incident = by_id(tx, "incidents", "incident_id", task["incident_id"])
    if incident and incident["status"] == "open":
        transition_cue(tx, incident, "closed")
    tx.emit("task_completed", "system", "inferred", task.copy())
    return {key: task[key] for key in ("task_id", "status")}


def pending_outcome(task):
    if task["status"] != "completed" or task["physical_outcome"]["status"] != "pending":
        raise Rejected("invalid_task_status")


def update_outcome(tx, task, outcome, **event_fields):
    task["physical_outcome"] = outcome
    tx.emit("task_outcome_updated", "agent", outcome["provenance"] or "inferred", {**task, **event_fields})
    return {key: task[key] for key in ("task_id", "status", "physical_outcome")}


def resolve_check(tx, body, task, policy):
    pending_outcome(task)
    evidence = outcome_evidence(tx, task, body.get("evidence_id"))
    report_video_s = tx.runtime.get("check_report_video_s", {}).get(task["task_id"], task["created_video_s"])
    if evidence["video_time_s"] <= report_video_s:
        raise Rejected("evidence_not_current")
    call_policy(tx, policy, "can_resolve", task_type=CHECK, task=task, table=tx.table(task["table_id"]),
                evidence=evidence)
    return update_outcome(tx, task, physical_outcome("resolved", evidence=evidence, now=tx.now))


def unresolve_check(tx, body, task):
    pending_outcome(task)
    if not description(body.get("reason")):
        raise Rejected("invalid_outcome")
    outcome = unresolved_physical_outcome(tx)
    return update_outcome(tx, task, outcome, unresolved_reason=body["reason"])


def register_timed_readiness(app, policy):
    app.state.observation_handlers.update({
        "likely_departure": observe_cue,
        "likely_departure_invalidated": observe_cue,
    })
    app.state.timed_handlers.update({
        "propose": lambda tx, body: propose_check(tx, body, policy),
        "assign": lambda tx, body, candidate: assign_pending_check(tx, body, candidate, policy),
        "report_done": report_check_done,
        "resolve": lambda tx, body, task: resolve_check(tx, body, task, policy),
        "unresolve": unresolve_check,
    })
    app.state.world_hooks.append(lambda tx: maintain_checks(tx, policy))
