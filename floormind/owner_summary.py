"""Store the supplied owner summary as an audit-only command."""

from math import isclose
from sys import float_info

from .decisions import description
from .evidence import valid_time
from .state import Rejected


CONSTRAINT_KINDS = (
    "reset_delay", "ready_not_seated", "table_mix_mismatch", "capacity_occupied", "insufficient_evidence",
)


def validate_evidence(tx, evidence_ids):
    if not isinstance(evidence_ids, list):
        raise Rejected("invalid_summary_evidence")
    for evidence_id in evidence_ids:
        if not isinstance(evidence_id, str) or not evidence_id:
            raise Rejected("invalid_summary_evidence")
        if tx.evidence_record(evidence_id) is None:
            raise Rejected("unknown_evidence", evidence_id=evidence_id)


def valid_seconds(value):
    return valid_time(value) and value <= float_info.max


def validate_window(window):
    if not isinstance(window, dict):
        raise Rejected("invalid_summary_window")
    start, end = window.get("from_video_s"), window.get("to_video_s")
    if not valid_seconds(start) or not valid_seconds(end) or start > end:
        raise Rejected("invalid_summary_window")


def validate_coverage(coverage, window):
    if not isinstance(coverage, dict):
        raise Rejected("invalid_summary_coverage")
    duration = window["to_video_s"] - window["from_video_s"] if window is not None else None
    for key in ("observed_s", "overlap_s", "unknown_s"):
        if key not in coverage:
            continue
        value = coverage[key]
        if not valid_seconds(value) or (duration is not None and value - duration > 1e-6):
            raise Rejected("invalid_summary_coverage")
    if coverage.get("unit") == "source_seconds" or "known_s" in coverage or "denominator_s" in coverage:
        known, unknown, denominator = (coverage.get(key) for key in ("known_s", "unknown_s", "denominator_s"))
        if (not all(valid_seconds(value) for value in (known, unknown, denominator))
                or not isclose(known, denominator - unknown, rel_tol=0, abs_tol=1e-6)
                or (duration is not None and not isclose(denominator, duration, rel_tol=0, abs_tol=1e-6))):
            raise Rejected("invalid_summary_coverage")


def normalize_history_summary(body, constraints):
    """Lift metadata already present in the original Part C event-history envelope."""
    if body["status"] == "unavailable" or any(key in body for key in ("source", "sample_size", "evidence_ids")):
        return body
    coverage = body["coverage"]
    if coverage.get("unit") != "source_seconds":
        return body
    sample_size, sources = coverage.get("sample_size"), coverage.get("sources")
    if type(sample_size) is not int or sample_size < 0:
        raise Rejected("invalid_summary_sample_size")
    if not isinstance(sources, list) or not all(description(source) for source in sources):
        raise Rejected("invalid_summary_source")
    evidence_ids = list(dict.fromkeys(ref for constraint in constraints for ref in constraint["evidence_ids"]))
    if body["status"] == "available" and not (sources and sample_size and coverage["known_s"] and evidence_ids):
        raise Rejected("invalid_summary_coverage")
    return {**body, "source": ", ".join(dict.fromkeys(sources)) or "unknown",
            "sample_size": sample_size, "evidence_ids": evidence_ids}


def record_owner_summary(tx, body):
    summary_id = body.get("summary_id")
    if not isinstance(summary_id, str) or not summary_id.strip():
        raise Rejected("invalid_summary_id")
    status = body.get("status")
    if status not in ("available", "insufficient_evidence", "unavailable"):
        raise Rejected("invalid_summary_status")
    required = status != "unavailable"

    if required or "window" in body:
        validate_window(body.get("window"))

    if required or "coverage" in body:
        validate_coverage(body.get("coverage"), body.get("window"))
    if required and "next_action" not in body:
        raise Rejected("missing_summary_next_action")
    next_action = body.get("next_action")
    if next_action is not None and not isinstance(next_action, str):
        raise Rejected("invalid_summary_next_action")

    constraints = body.get("constraints", None if required else [])
    if not isinstance(constraints, list):
        raise Rejected("invalid_summary_constraints")
    for constraint in constraints:
        if not isinstance(constraint, dict) or constraint.get("kind") not in CONSTRAINT_KINDS:
            raise Rejected("invalid_summary_constraints")
        if "observed_delay_s" in constraint and not valid_time(constraint["observed_delay_s"]):
            raise Rejected("invalid_summary_delay")
        validate_evidence(tx, constraint.get("evidence_ids"))

    body = normalize_history_summary(body, constraints)
    source, sample_size = body.get("source"), body.get("sample_size")
    if (required or "source" in body) and not description(source):
        raise Rejected("invalid_summary_source")
    if (required or "sample_size" in body) and (type(sample_size) is not int or sample_size < 0):
        raise Rejected("invalid_summary_sample_size")
    validate_evidence(tx, body.get("evidence_ids", None if required else []))

    summary = {key: value for key, value in body.items() if key not in ("session_id", "command_id")}
    tx.state["owner_summary"] = summary
    tx.emit("owner_summary_recorded", "agent", "inferred", summary)
    return {"summary_id": summary_id}
