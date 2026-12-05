"""Shared candidate, assignment, staff and evidence lifecycle operations."""

from .perception import newer_frame
from .state import Rejected, timestamp
from .world import staff_eligible

BUSY = ("assigned", "acknowledged")
OPEN = (*BUSY, "reported_done")
BLOCKED_VIEW = ("view_blocked", "tabletop_blocked", "feed_frozen", "feed_ended", "worker_down", "stale")


def by_id(tx, collection, key, value):
    return next((record for record in tx.state[collection] if record[key] == value), None)


def decision_for(tx, decision_id):
    record = by_id(tx, "decisions", "decision_id", decision_id)
    if record is None:
        raise Rejected("unknown_decision")
    return record


def task_for(tx, task_id):
    task = by_id(tx, "tasks", "task_id", task_id)
    if task is None:
        raise Rejected("unknown_task")
    return task


def record_candidate(tx, body, hold_reason=None):
    candidate = {
        key: body.get(key)
        for key in ("decision_id", "incident_id", "task_type", "table_id", "reason", "evidence_ids")
    }
    candidate.update(candidate_id=tx.next_id("cnd"), status="pending", hold_reason=hold_reason,
                     task_id=None, verification=None)
    tx.runtime.setdefault("candidate_outcomes", {})[candidate["candidate_id"]] = body["expected_outcome"]
    tx.state["candidates"].append(candidate)
    tx.table(candidate["table_id"])["open_candidate_ids"].append(candidate["candidate_id"])
    tx.emit("candidate_proposed", "agent", work_provenance(tx, candidate), candidate.copy())
    tx.bump("candidate_rev")
    return candidate


def work_provenance(tx, candidate):
    if tx.state["mode"] == "fixture" and candidate["task_type"] == "readiness_check":
        return "simulation"
    return "inferred"


def commit_assignment(tx, candidate, decision, staff, baseline, *, assigned_at=None):
    candidate_id = candidate["candidate_id"]
    task_id = tx.next_id("tsk")
    task = {
        key: candidate[key]
        for key in ("candidate_id", "incident_id", "task_type", "table_id", "verification")
    }
    reason = decision["reason"]
    for item in (tx.state["ranking"] or {}).get("items", []):
        if item["candidate_id"] == candidate_id and tx.state["ranking"]["decision_id"] == decision["decision_id"]:
            reason = item["reason"]
            break
    task.update(task_id=task_id, decision_id=decision["decision_id"], status="assigned",
                assignee_staff_id=staff["staff_id"], reason=reason, evidence_ids=[baseline["evidence_id"]],
                expected_outcome=tx.runtime["candidate_outcomes"][candidate_id],
                reported={"outcome": None, "at": None}, resolution_evidence_id=None,
                physical_outcome=physical_outcome("pending"), created_video_s=tx.state["video_time_s"],
                assigned_at=timestamp(tx.clock() if assigned_at is None else assigned_at),
                provenance=work_provenance(tx, candidate))
    tx.runtime.setdefault("task_baselines", {})[task_id] = baseline["evidence_id"]
    candidate.update(status="dispatched", task_id=task_id, hold_reason=None)
    tx.state["tasks"].append(task)
    table = tx.table(task["table_id"])
    table["open_candidate_ids"].remove(candidate_id)
    table["open_task_ids"].append(task_id)
    staff.update(committed_task_id=task_id, eligible_for_new_task=False)
    decision["commit_result"] = "assigned"
    tx.emit("task_assigned", "agent", task["provenance"], task.copy(), include_commit_time=True)
    tx.requires_playing_feed = True
    tx.bump("candidate_rev")
    tx.bump("staff_rev")
    return {"result": "assigned", "candidate_id": candidate_id, "task_id": task_id}


def assignment_staff(tx, staff_id):
    staff = by_id(tx, "staff", "staff_id", staff_id)
    if staff is None or not staff["checked_in"]:
        raise Rejected("staff_not_checked_in")
    if not staff["available"]:
        raise Rejected("staff_unavailable")
    if staff["role"] not in tx.runtime["staff_roles"]:
        raise Rejected("role_not_eligible")
    if staff["committed_task_id"] is not None:
        raise Rejected("staff_busy")
    return staff


def release_staff(tx, task):
    staff = by_id(tx, "staff", "staff_id", task["assignee_staff_id"])
    if staff and staff["committed_task_id"] == task["task_id"]:
        staff["committed_task_id"] = None
        staff["eligible_for_new_task"] = staff_eligible(staff)
        tx.bump("staff_rev")


def record_staff_report(tx, body, task, allowed_outcomes):
    if body.get("staff_id") != task["assignee_staff_id"]:
        raise Rejected("wrong_assignee")
    if task["status"] not in BUSY:
        raise Rejected("invalid_task_status")
    outcome = body.get("outcome")
    note = body.get("note")
    if outcome not in allowed_outcomes or (note is not None and not isinstance(note, str)):
        raise Rejected("invalid_outcome")
    task.update(status="reported_done", reported={"outcome": outcome, "at": timestamp(tx.now)})
    if task["task_type"] == "clear_table":
        tx.table(task["table_id"])["operational_status"] = None
    tx.emit("task_reported_done", "staff", "external", {**task, "note": note})
    release_staff(tx, task)


def remove_open_task(tx, task):
    open_ids = tx.table(task["table_id"])["open_task_ids"]
    if task["task_id"] in open_ids:
        open_ids.remove(task["task_id"])


def physical_outcome(status, *, evidence=None, now=None):
    return {
        "status": status, "evidence_id": evidence["evidence_id"] if evidence else None,
        "evaluated_at": timestamp(now) if now else None,
        "provenance": evidence["provenance"] if evidence else None,
    }


def unresolved_physical_outcome(tx):
    outcome = physical_outcome("unresolved", now=tx.now)
    if tx.state["mode"] == "fixture":
        outcome["provenance"] = "simulation"
    return outcome


def bound_evidence(tx, evidence_id, table_id=None):
    if not isinstance(evidence_id, str):
        return None
    evidence = tx.evidence(evidence_id)
    if evidence is None or (table_id is not None and evidence["table_id"] != table_id):
        return None
    if (evidence["camera_id"] != tx.runtime["camera"]["camera_id"]
            or evidence["segment_id"] != tx.state["segment_id"]):
        return None
    return evidence


def current_evidence(tx, evidence_id, table_id):
    evidence = bound_evidence(tx, evidence_id, table_id)
    if (evidence is None or evidence["repeated_frame"] or tx.state["feed"]["status"] != "playing"
            or not 0 <= tx.state["video_time_s"] - evidence["video_time_s"] <= 15):
        return None
    return evidence


def outcome_evidence(tx, task, evidence_id):
    table = tx.table(task["table_id"])
    evidence = current_evidence(tx, evidence_id, table["table_id"])
    baseline_id = tx.runtime.get("task_baselines", {}).get(task["task_id"])
    baseline = bound_evidence(tx, baseline_id, table["table_id"])
    if evidence is None:
        raise Rejected("evidence_not_current")
    ready_reading = tx.runtime.get("ready_evidence", {}).get(table["table_id"], {}).get(evidence_id, {})
    observed_ready = table["evidence_id"] == evidence_id or ready_reading.get("table_rev") == table["table_rev"]
    if (baseline is None or table["stale"] or table["reason"] in BLOCKED_VIEW
            or table["occupancy"] != "vacant" or table["readiness"] != "ready"
            or not observed_ready or evidence["video_time_s"] <= task["created_video_s"]
            or not newer_frame(evidence, baseline)):
        raise Rejected("evidence_not_current")
    return evidence


def duplicate_work(tx, table_id, task_type, *, exclude_candidate=None):
    return any(
        item["table_id"] == table_id and item["task_type"] == task_type
        and item["status"] == "pending" and item["candidate_id"] != exclude_candidate
        for item in tx.state["candidates"]
    ) or any(
        item["table_id"] == table_id and item["task_type"] == task_type and item["status"] in OPEN
        for item in tx.state["tasks"]
    )
