"""Transactional Part A command gates for ranked work."""

from copy import deepcopy

from .decisions import (
    RANKING_CHOICES, contextual_tables, dependencies_match, description, evidence_ids_valid, identifier, record_decision,
    timezone_timestamp,
)
from .perception import BLOCKED_VIEW
from .state import Rejected
from .task_lifecycle import (
    OPEN, assignment_staff, by_id, commit_assignment, current_evidence, decision_for,
    duplicate_work, outcome_evidence, physical_outcome, record_candidate, record_staff_report, release_staff,
    remove_open_task, task_for, unresolved_physical_outcome,
)


class FixturePolicy:
    """The operation rules exercised against labeled test-harness inputs."""

    @staticmethod
    def can_propose(context):
        if context.get("task_type") == "readiness_check":
            return []
        table = context["table"]
        return [] if (table["occupancy"], table["readiness"]) == ("vacant", "needs_clearing") else ["obsolete"]

    @staticmethod
    def can_assign(context):
        if context.get("task_type") == "readiness_check":
            return []
        verification = context["candidate"]["verification"]
        return [] if verification and verification["origin"] == "test_harness" else ["verification_required"]

    @staticmethod
    def can_resolve(context):
        if context.get("task_type") == "readiness_check":
            return [] if context["evidence"]["provenance"] == "simulation" else ["evidence_not_current"]
        return [] if context["evidence"]["source_kind"] == "fixture_script" else ["evidence_not_current"]


def call_policy(tx, policy, operation, **context):
    if tx.state["mode"] == "fixture":
        policy = FixturePolicy
    if policy is None:
        raise Rejected("policy_unavailable")
    fn = getattr(policy, operation, None)
    if fn is None:
        raise Rejected("policy_unavailable")
    result = fn(deepcopy({"mode": tx.state["mode"], "video_time_s": tx.state["video_time_s"], **context}))
    if isinstance(result, str) and result == "ok":
        return
    if not isinstance(result, (tuple, list)) or not all(description(reason) for reason in result):
        raise Rejected("policy_unavailable")
    if result:
        raise Rejected(*result)


def clearing_facts(table):
    return (table["occupancy"], table["readiness"]) == ("vacant", "needs_clearing")


def clearing_evidence(tx, table):
    if table["stale"] or table["reason"] in BLOCKED_VIEW:
        return None
    return current_evidence(tx, table["evidence_id"], table["table_id"])


def verification_usable(tx, candidate, table):
    verdict = candidate["verification"]
    return (
        verdict is not None and verdict["verdict"] == "supported"
        and verdict["checked_table_rev"] == table["table_rev"]
        and clearing_facts(table) and clearing_evidence(tx, table) is not None
        and all(current_checked_evidence(tx, ref, table) for ref in verdict["checked_evidence_ids"])
    )


def close_attention(tx, incident):
    incident["status"] = "closed"
    table = tx.table(incident["table_id"])
    table["open_incident_ids"].remove(incident["incident_id"])


def cancel_candidate(tx, candidate, reason):
    candidate.update(status="cancelled", hold_reason=reason)
    table = tx.table(candidate["table_id"])
    table["open_candidate_ids"].remove(candidate["candidate_id"])
    tx.emit("candidate_cancelled", "system", "inferred", candidate.copy())
    tx.bump("candidate_rev")


def maintain_clearing(tx, policy):
    for candidate in tx.state["candidates"]:
        if candidate["status"] != "pending" or candidate["task_type"] != "clear_table":
            continue
        table = tx.table(candidate["table_id"])
        evidence = clearing_evidence(tx, table)
        incident = by_id(tx, "incidents", "incident_id", candidate["incident_id"])
        if not clearing_facts(table) or evidence is None or (incident and incident["status"] != "open"):
            cancel_candidate(tx, candidate, "obsolete")
            continue
        try:
            call_policy(tx, policy, "can_propose", table=table, incident=incident, evidence=evidence)
        except Rejected as error:
            cancel_candidate(tx, candidate, error.reasons[0])
            continue
        hold_reason = None if verification_usable(tx, candidate, table) else "verification_required"
        if candidate["hold_reason"] != hold_reason:
            candidate["hold_reason"] = hold_reason
            tx.bump("candidate_rev")

    for table in tx.state["tables"]:
        table_id = table["table_id"]
        attention = next((incident for incident in tx.state["incidents"] if incident["table_id"] == table_id
                          and incident["kind"] == "table_attention" and incident["status"] == "open"), None)
        needs_attention = clearing_facts(table) and clearing_evidence(tx, table) is not None
        if attention is None and needs_attention:
            attention = {
                "incident_id": tx.next_id("inc"), "table_id": table_id, "kind": "table_attention",
                "status": "open", "opened_video_s": table["state_since_video_s"], "expires_at": None,
                "evidence_id": table["evidence_id"], "provenance": table["provenance"],
            }
            tx.state["incidents"].append(attention)
            table["open_incident_ids"].append(attention["incident_id"])
        elif attention and not needs_attention and not duplicate_work(tx, table_id, "clear_table"):
            close_attention(tx, attention)


def propose_clearing(tx, body, policy):
    decision = decision_for(tx, body.get("decision_id"))
    if decision["status"] != "ok" or decision.get("choice") != "propose_clear_table":
        raise Rejected("decision_not_actionable")
    table = tx.table(body.get("table_id"))
    table_id = table["table_id"]
    supplied_incident = body.get("incident_id")
    incident_id = supplied_incident or decision.get("incident_id")
    incident = by_id(tx, "incidents", "incident_id", incident_id)
    if incident_id is not None and (
        incident is None or incident["table_id"] != table_id or incident["kind"] != "table_attention"
        or incident["status"] != "open" or decision.get("incident_id") != incident_id
    ):
        raise Rejected("invalid_incident")
    if duplicate_work(tx, table_id, "clear_table"):
        raise Rejected("duplicate_task")
    if not clearing_facts(table):
        raise Rejected("obsolete")
    evidence = clearing_evidence(tx, table)
    if evidence is None:
        raise Rejected("evidence_not_current")
    if (not description(body.get("reason")) or not evidence_ids_valid(tx, body.get("evidence_ids"), table_id)
            or not body["evidence_ids"] or body.get("expected_outcome") != {"readiness": "ready"}):
        raise Rejected("invalid_proposal")
    if evidence["evidence_id"] not in body["evidence_ids"] and not any(
        current_evidence(tx, ref, table_id) is not None for ref in body["evidence_ids"]
    ):
        raise Rejected("evidence_not_current")
    depends_on = body.get("depends_on")
    if depends_on != decision.get("depends_on") or not dependencies_match(tx, depends_on, {table_id}):
        raise Rejected("stale_decision")
    call_policy(tx, policy, "can_propose", table=table, incident=incident, evidence=evidence)
    candidate = record_candidate(tx, {**body, "incident_id": incident_id}, hold_reason="verification_required")
    decision["commit_result"] = "pending"
    return {"result": "pending", "candidate_id": candidate["candidate_id"], "task_id": None,
            "hold_reason": candidate["hold_reason"]}


def assign_clearing(tx, body, candidate_id, policy):
    if tx.state["dispatch_hold"]["hold"]:
        raise Rejected("dispatch_held")
    candidate = by_id(tx, "candidates", "candidate_id", candidate_id)
    if candidate is None:
        raise Rejected("unknown_candidate")
    if candidate["status"] != "pending":
        raise Rejected("not_pending")
    if candidate["task_type"] != "clear_table":
        raise Rejected("invalid_task_type")
    table_id = candidate["table_id"]
    if duplicate_work(tx, table_id, "clear_table", exclude_candidate=candidate_id):
        raise Rejected("duplicate_task")
    table = tx.table(table_id)
    if not clearing_facts(table):
        raise Rejected("obsolete")
    evidence = clearing_evidence(tx, table)
    if evidence is None:
        raise Rejected("evidence_not_current")
    if not verification_usable(tx, candidate, table):
        raise Rejected("verification_required")
    staff = assignment_staff(tx, body.get("staff_id"))
    decision = decision_for(tx, body.get("decision_id"))
    ranking = tx.state["ranking"]
    depends_on = body.get("depends_on")
    if (ranking is None or ranking["status"] != "current" or decision["status"] != "ok"
            or decision["kind"] != "ranking" or decision.get("choice") not in RANKING_CHOICES
            or ranking["decision_id"] != decision["decision_id"]
            or candidate_id not in ranking["candidate_ids"] or depends_on != decision.get("depends_on")
            or not dependencies_match(tx, depends_on, contextual_tables(tx, [table_id]))):
        raise Rejected("stale_decision")
    incident = by_id(tx, "incidents", "incident_id", candidate["incident_id"])
    call_policy(tx, policy, "can_propose", table=table, incident=incident, evidence=evidence)
    call_policy(tx, policy, "can_assign", candidate=candidate, staff=staff, table=table, evidence=evidence,
                decision=decision, incident=incident)
    return commit_assignment(tx, candidate, decision, staff, evidence)


def current_checked_evidence(tx, evidence_id, table):
    evidence = current_evidence(tx, evidence_id, table["table_id"])
    return evidence is not None and evidence["video_time_s"] >= table["state_since_video_s"]


def verify_candidate(tx, body, candidate_id, policy):
    origin = body.get("origin")
    if origin == "test_harness" and tx.state["mode"] != "fixture":
        raise Rejected("simulation_not_allowed")
    if (origin == "independent_runtime" and tx.state["mode"] == "replay"
            and getattr(policy, "verifier_configured", True) is False):
        raise Rejected("verification_required")
    candidate = by_id(tx, "candidates", "candidate_id", candidate_id)
    if candidate is None:
        raise Rejected("unknown_candidate")
    if candidate["status"] != "pending" or candidate["task_type"] != "clear_table":
        raise Rejected("not_pending")
    verification_id = body.get("verification_id")
    if not identifier(verification_id, "vrf"):
        raise Rejected("invalid_verification_id")
    prior = tx.recalled("verification", verification_id)
    if prior is not None:
        if prior["candidate_id"] != candidate_id:
            raise Rejected("invalid_verification_id")
        return prior

    verdict = body.get("verdict")
    table_id = candidate["table_id"]
    table = tx.table(table_id)
    refs = body.get("checked_evidence_ids")
    checked_rev = body.get("checked_table_rev")
    if (origin not in ("test_harness", "independent_runtime")
            or verdict not in ("supported", "contradicted", "insufficient", "unavailable")
            or not description(body.get("verifier_id")) or not isinstance(body.get("notes"), str)
            or not timezone_timestamp(body.get("checked_at"))
            or type(checked_rev) is not int or checked_rev != table["table_rev"]
            or not evidence_ids_valid(tx, refs, table_id)
            or len(refs) != len(set(refs))):
        raise Rejected("invalid_verification")
    if verdict in ("supported", "contradicted") and (
        not refs or not all(current_checked_evidence(tx, ref, table) for ref in refs)
    ):
        raise Rejected("evidence_not_current")
    actor, provenance = ("fixture", "simulation") if origin == "test_harness" else ("verifier", "inferred")
    record = {
        key: body[key] for key in ("verification_id", "verdict", "origin", "verifier_id",
                                  "checked_evidence_ids", "checked_table_rev", "checked_at", "notes")
    }
    record["provenance"] = provenance
    candidate["verification"] = record
    tx.emit("candidate_verification_recorded", actor, provenance, {"candidate_id": candidate_id, **record})
    if verdict == "contradicted":
        cancel_candidate(tx, candidate, "contradicted")
    response = {"candidate_id": candidate_id, **{
        key: record[key] for key in ("verification_id", "verdict", "origin", "provenance")
    }}
    tx.remember("verification", verification_id, response)
    return response


def acknowledge(tx, body, task_id):
    task = task_for(tx, task_id)
    if body.get("staff_id") != task["assignee_staff_id"]:
        raise Rejected("wrong_assignee")
    if task["status"] != "assigned":
        raise Rejected("invalid_task_status")
    task["status"] = "acknowledged"
    if task["task_type"] == "clear_table":
        tx.table(task["table_id"])["operational_status"] = "clearing_underway"
    tx.emit("task_acknowledged", "staff", "external", task.copy())
    return {"task_id": task_id, "status": task["status"]}


def report_clearing_done(tx, body, task):
    record_staff_report(tx, body, task, ("done",))
    return {"task_id": task["task_id"], "status": task["status"]}


def resolve_clearing(tx, body, task, policy):
    if task["status"] != "reported_done":
        raise Rejected("invalid_task_status")
    evidence = outcome_evidence(tx, task, body.get("evidence_id"))
    call_policy(tx, policy, "can_resolve", task=task, table=tx.table(task["table_id"]), evidence=evidence)
    task.update(status="resolved", resolution_evidence_id=evidence["evidence_id"],
                physical_outcome=physical_outcome("resolved", evidence=evidence, now=tx.now))
    remove_open_task(tx, task)
    tx.emit("task_resolved", "agent", task["physical_outcome"]["provenance"], task.copy())
    return {key: task[key] for key in ("task_id", "status", "physical_outcome")}


def unresolve_clearing(tx, body, task):
    if task["status"] not in OPEN:
        raise Rejected("invalid_task_status")
    if not description(body.get("reason")):
        raise Rejected("invalid_outcome")
    outcome = unresolved_physical_outcome(tx)
    task.update(status="unresolved", physical_outcome=outcome)
    tx.table(task["table_id"])["operational_status"] = None
    remove_open_task(tx, task)
    release_staff(tx, task)
    tx.emit("task_unresolved", "agent", outcome["provenance"] or "inferred",
            {**task, "unresolved_reason": body["reason"]})
    return {key: task[key] for key in ("task_id", "status", "physical_outcome")}


def register_operations(app, add_command, policy):
    app.state.timed_handlers = {}
    app.state.world_hooks.append(lambda tx: maintain_clearing(tx, policy))

    def propose(tx, body):
        proposal_id = body.get("proposal_id")
        if not (identifier(proposal_id, "prop") or identifier(proposal_id, "prp")):
            raise Rejected("invalid_proposal_id")
        task_type = body.get("task_type")
        if task_type == "clear_table":
            return propose_clearing(tx, body, policy)
        if task_type == "readiness_check" and "propose" in app.state.timed_handlers:
            return app.state.timed_handlers["propose"](tx, body)
        raise Rejected("invalid_task_type")

    def assign(tx, body, candidate_id):
        candidate = by_id(tx, "candidates", "candidate_id", candidate_id)
        handler = app.state.timed_handlers.get("assign")
        if handler and candidate and candidate["task_type"] == "readiness_check":
            return handler(tx, body, candidate)
        return assign_clearing(tx, body, candidate_id, policy)

    def run_task(tx, body, task_id, operation, clearing_handler):
        task = task_for(tx, task_id)
        if task["task_type"] == "clear_table":
            return clearing_handler(tx, body, task)
        handler = app.state.timed_handlers.get(operation)
        if task["task_type"] != "readiness_check" or handler is None:
            raise Rejected("invalid_task_type")
        return handler(tx, body, task)

    def report_done(tx, body, task_id):
        return run_task(tx, body, task_id, "report_done", report_clearing_done)

    def resolve(tx, body, task_id):
        result = run_task(tx, body, task_id, "resolve", lambda tx, body, task: resolve_clearing(tx, body, task, policy))
        tx.requires_playing_feed = True
        return result

    def unresolve(tx, body, task_id):
        return run_task(tx, body, task_id, "unresolve", unresolve_clearing)

    def verification(tx, body, candidate_id):
        return verify_candidate(tx, body, candidate_id, policy)

    agent = {"actor": "agent", "provenance": "inferred"}
    staff = {"actor": "staff", "provenance": "external"}
    add_command(app, "/decisions", record_decision, **agent)
    add_command(app, "/actions", propose, alias="proposal_id", gate_rejection_event="proposal_rejected", **agent)
    add_command(app, "/candidates/{candidate_id}/assign", assign, gate_rejection_event="assign_rejected", **agent)
    add_command(app, "/candidates/{candidate_id}/verification", verification, actor="verifier", provenance="inferred")
    add_command(app, "/tasks/{task_id}/ack", acknowledge, **staff)
    add_command(app, "/tasks/{task_id}/report-done", report_done, **staff)
    add_command(app, "/tasks/{task_id}/resolve", resolve, **agent)
    add_command(app, "/tasks/{task_id}/unresolve", unresolve, **agent)
