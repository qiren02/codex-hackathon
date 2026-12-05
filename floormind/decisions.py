"""Immutable agent decision records and validated ranking publication."""

import re
from datetime import datetime

from .state import Rejected
from .task_lifecycle import bound_evidence, by_id


RANKING_CHOICES = ("rank_pending", "assign_top")


def identifier(value, prefix):
    return isinstance(value, str) and value.startswith(prefix + "_") and len(value) > len(prefix) + 1


def description(value):
    return isinstance(value, str) and bool(value.strip())


def timezone_timestamp(value):
    try:
        return datetime.fromisoformat(value).utcoffset() is not None
    except (TypeError, ValueError):
        return False


def evidence_ids_valid(tx, ids, table_id=None):
    return isinstance(ids, list) and all(bound_evidence(tx, item, table_id) is not None for item in ids)


def dependencies_match(tx, depends_on, required_tables, *, contextual=True):
    if not isinstance(depends_on, dict):
        return False
    tables = depends_on.get("table_rev")
    if not isinstance(tables, dict) or not required_tables.issubset(tables):
        return False
    actual_tables = {table["table_id"]: table["table_rev"] for table in tx.state["tables"]}
    if any(type(rev) is not int or actual_tables.get(table_id) != rev for table_id, rev in tables.items()):
        return False
    return all(
        (not contextual and key not in depends_on) or
        (type(depends_on.get(key)) is int and depends_on[key] == rev)
        for key, rev in tx.state["stamps"].items()
    )


def contextual_tables(tx, target_tables):
    required = set(target_tables)
    tables = tx.state["tables"]
    largest_target = max((table["capacity"] for table in tables if table["table_id"] in required), default=0)
    for party in tx.state["waiting_parties"]:
        if party["status"] == "waiting" and party["size"] <= largest_target:
            required.update(table["table_id"] for table in tables if table["capacity"] >= party["size"])
    return required


def ranking_status(tx, body):
    if body.get("choice") not in RANKING_CHOICES:
        return "invalid"
    order = body.get("candidate_ids")
    items = body.get("items")
    if (not isinstance(order, list) or not all(identifier(candidate, "cnd") for candidate in order)
            or len(order) != len(set(order)) or not isinstance(items, list) or len(items) != len(order)):
        return "invalid"
    if any(
        not isinstance(item, dict) or item.get("candidate_id") != candidate_id
        or type(item.get("rank")) is not int or item["rank"] != rank
        or not description(item.get("reason")) or not evidence_ids_valid(tx, item.get("evidence_ids"))
        for rank, (candidate_id, item) in enumerate(zip(order, items, strict=True), 1)
    ):
        return "invalid"
    pending = {
        candidate["candidate_id"]: candidate["table_id"]
        for candidate in tx.state["candidates"] if candidate["status"] == "pending"
    }
    required_tables = contextual_tables(tx, pending.values())
    refs = [*body["evidence_ids"], *(ref for item in items for ref in item["evidence_ids"])]
    required_tables.update(bound_evidence(tx, ref)["table_id"] for ref in refs)
    if not dependencies_match(tx, body.get("depends_on"), required_tables):
        return "late"
    if set(order) != pending.keys():
        return "invalid"
    return "ok"


def canonical_choice(body):
    """Translate the unambiguous choices used by the original Part C worker."""
    choice = body.get("choice")
    if body["kind"] == "hold" and choice == "propose":
        return "propose_clear_table"
    order = body.get("candidate_ids")
    if (body["kind"] == "ranking" and isinstance(order, list) and order
            and all(identifier(candidate, "cnd") for candidate in order)
            and choice == f"order:{','.join(order)}"):
        return "rank_pending"
    return choice


def record_decision(tx, body):
    decision_id = body.get("decision_id")
    if not identifier(decision_id, "dec"):
        raise Rejected("invalid_decision_id")
    previous = tx.recalled("decision", decision_id)
    if previous is not None:
        return previous
    kind, submitted_status = body.get("kind"), body.get("status")
    if (kind not in ("timed_check", "ranking", "hold", "outcome")
            or submitted_status not in ("ok", "failed", "invalid", "late")):
        raise Rejected("invalid_decision")
    supplied_choice = body.get("choice")
    choice = canonical_choice(body)
    if choice != supplied_choice:
        body = {**body, "choice": choice, "submitted_choice": supplied_choice}
    model_output = body.get("model_output")
    fixture_stub = (kind == "timed_check" and isinstance(model_output, dict)
                    and model_output.get("source") == "fixture_agent_stub")
    status = submitted_status
    if status == "ok":
        incident_id = body.get("incident_id")
        digest = body.get("inputs_digest")
        if (not description(body.get("choice")) or not description(body.get("reason"))
                or not timezone_timestamp(body.get("decided_at"))
                or not isinstance(digest, str) or re.fullmatch(r"sha256:[0-9a-f]{64}", digest) is None
                or "model_output" not in body
                or not evidence_ids_valid(tx, body.get("evidence_ids"))
                or (incident_id is not None and by_id(tx, "incidents", "incident_id", incident_id) is None)):
            status = "invalid"
        elif kind == "ranking":
            status = ranking_status(tx, body)
        elif kind == "timed_check":
            incident = by_id(tx, "incidents", "incident_id", incident_id)
            if (body["choice"] not in ("check_readiness", "wait")
                    or (incident and incident["kind"] != "likely_departure")
                    or (fixture_stub and tx.state["mode"] != "fixture")):
                status = "invalid"
            elif incident and incident["status"] == "expired":
                status = "late"
    record = {key: value for key, value in body.items() if key not in ("session_id", "command_id")}
    record.update(status=status, commit_result=None)
    if status != submitted_status:
        record["submitted_status"] = submitted_status
    tx.runtime.setdefault("decision_records", {})[decision_id] = record
    view = {
        key: record[key] for key in (
            "decision_id", "kind", "incident_id", "candidate_ids", "choice", "status",
            "reason", "evidence_ids", "decided_at", "commit_result", "depends_on",
        ) if key in record
    }
    tx.state["decisions"].append(view)
    published = kind == "ranking" and status == "ok"
    if published:
        tx.state["ranking"] = {
            key: record[key] for key in ("decision_id", "candidate_ids", "items", "decided_at", "depends_on")
        }
        tx.state["ranking"]["status"] = "current"
    provenance = "simulation" if fixture_stub and tx.state["mode"] == "fixture" else "inferred"
    tx.emit("decision_recorded", "agent", provenance, {**record, "ranking_published": published})
    result = {"decision_id": decision_id, "recorded": True, "ranking_published": published}
    tx.remember("decision", decision_id, result)
    return result
