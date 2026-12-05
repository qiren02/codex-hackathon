"""Record early departure cues independently of stabilized occupancy."""

from datetime import datetime, timedelta

from .decisions import identifier, timezone_timestamp
from .evidence import valid_time
from .perception import (
    BLOCKED_VIEW, FEED_LOSS, check_table_freshness, newer_frame, observation_timings, register_feed_frame,
)
from .state import Rejected, timestamp
from .task_lifecycle import bound_evidence, by_id, current_evidence

CUE_TTL_SECONDS = 20


def cue_evidence(tx, table, body, *, fresh=True):
    evidence = bound_evidence(tx, body.get("evidence_id"), table["table_id"])
    if (evidence is None or not valid_time(body.get("video_time_s"))
            or evidence["video_time_s"] != body["video_time_s"] or evidence["repeated_frame"]
            or (fresh and tx.state["video_time_s"] - evidence["video_time_s"] > 15)
            or any(key in body and body[key] != evidence[key] for key in ("frame_index", "camera_id", "segment_id"))):
        raise Rejected("evidence_not_current")
    return evidence


def open_cue(tx, body):
    table = tx.table(body.get("table_id"))
    if tx.state["mode"] == "replay" and not table["monitored"]:
        raise Rejected("not_monitored")
    confidence = body.get("confidence")
    detections = body.get("detections")
    if not isinstance(detections, dict):
        raise Rejected("invalid_departure_cue")
    scripted = tx.state["mode"] == "fixture"
    complete_departure = detections.get("complete_departure", True if scripted else None)
    seated_remaining = detections.get("seated_remaining", 0 if scripted else None)
    if (not timezone_timestamp(body.get("cue_started_at")) or body.get("visibility") != "usable"
            or not valid_time(confidence) or confidence > 1 or complete_departure is not True
            or type(seated_remaining) is not int or seated_remaining != 0):
        raise Rejected("invalid_departure_cue")
    if table["occupancy"] != "occupied":
        raise Rejected("obsolete")
    if tx.state["feed"]["status"] != "playing" or table["stale"] or table["reason"] in BLOCKED_VIEW:
        raise Rejected("evidence_not_current")
    evidence = cue_evidence(tx, table, body)
    previous = tx.runtime["table_frames"].get(table["table_id"])
    if previous and not (newer_frame(evidence, previous) or (
        evidence["video_time_s"] == previous["video_time_s"] and evidence["frame_index"] == previous["frame_index"]
    )):
        raise Rejected("evidence_not_current")
    if any(incident["kind"] == "likely_departure" and incident["table_id"] == table["table_id"]
           and (incident["status"] == "open" or evidence["video_time_s"] <= incident["opened_video_s"])
           for incident in tx.state["incidents"]):
        raise Rejected("duplicate_incident")

    if register_feed_frame(tx, evidence) == "repeated":
        raise Rejected("evidence_not_current")
    check_table_freshness(tx)
    if table["stale"]:
        raise Rejected("evidence_not_current")
    incident = {
        "incident_id": tx.next_id("inc"), "kind": "likely_departure", "status": "open",
        "table_id": table["table_id"], "observation_id": body["observation_id"],
        "opened_video_s": evidence["video_time_s"], "cue_started_at": body["cue_started_at"],
        "received_at": timestamp(tx.received_at),
        "expires_at": timestamp(tx.received_at + timedelta(seconds=CUE_TTL_SECONDS)),
        "evidence_id": evidence["evidence_id"], "provenance": body["provenance"],
    }
    tx.state["incidents"].append(incident)
    table["open_incident_ids"].append(incident["incident_id"])
    tx.emit("likely_departure", body["actor"], body["provenance"], {
        **incident, **{key: body[key] for key in ("visibility", "confidence", "detections")},
        **observation_timings(body),
    }, evidence["video_time_s"])
    return {key: incident[key] for key in ("incident_id", "status", "expires_at")}


def transition_cue(tx, incident, status):
    incident["status"] = status
    tx.table(incident["table_id"])["open_incident_ids"].remove(incident["incident_id"])


def invalidate_cue(tx, incident, reason, *, body=None):
    transition_cue(tx, incident, "invalidated")
    incident["invalidated_reason"] = reason
    payload = {**incident, "invalidates_observation_id": incident["observation_id"], "reason": reason}
    if body is None:
        tx.emit("likely_departure_invalidated", "system", "inferred", payload)
        return
    payload.update(observation_id=body["observation_id"], evidence_id=body["evidence_id"],
                   **observation_timings(body))
    tx.emit("likely_departure_invalidated", body["actor"], body["provenance"], payload, body["video_time_s"])


def invalidate_observation(tx, body):
    table = tx.table(body.get("table_id"))
    original_id = body.get("invalidates_observation_id")
    incident = next((item for item in tx.state["incidents"] if item["kind"] == "likely_departure"
                     and item["observation_id"] == original_id), None)
    if incident is None or incident["table_id"] != table["table_id"]:
        raise Rejected("invalid_incident")
    reason = body.get("reason")
    if reason not in ("guest_returned", "view_blocked"):
        raise Rejected("invalid_invalidation_reason")
    open_incident = incident["status"] == "open"
    evidence = cue_evidence(tx, table, body, fresh=open_incident)
    baseline = bound_evidence(tx, incident["evidence_id"], table["table_id"])
    if not newer_frame(evidence, baseline):
        raise Rejected("evidence_not_current")
    if open_incident:
        if register_feed_frame(tx, evidence) == "repeated":
            raise Rejected("evidence_not_current")
        check_table_freshness(tx)
        invalidate_cue(tx, incident, reason, body=body)
    return {key: incident[key] for key in ("incident_id", "status")}


def observe_cue(tx, body):
    observation_id = body.get("observation_id")
    if not identifier(observation_id, "obs"):
        raise Rejected("invalid_observation_id")
    kind = body["kind"]
    prior = tx.recalled(kind, observation_id)
    if prior is not None:
        return prior
    result = open_cue(tx, body) if kind == "likely_departure" else invalidate_observation(tx, body)
    tx.remember(kind, observation_id, result)
    return result


def maintain_cues(tx):
    feed_status = tx.state["feed"]["status"]
    for incident in tx.state["incidents"]:
        if incident["kind"] != "likely_departure" or incident["status"] != "open":
            continue
        if tx.now >= datetime.fromisoformat(incident["expires_at"]):
            transition_cue(tx, incident, "expired")
            tx.emit("incident_expired", "system", "inferred", incident.copy())
            continue
        table = tx.table(incident["table_id"])
        if feed_status != "playing":
            invalidate_cue(tx, incident, FEED_LOSS.get(feed_status, feed_status))
        elif table["stale"] or table["occupancy"] == "unknown" or table["reason"] in BLOCKED_VIEW:
            invalidate_cue(tx, incident, table["reason"] or "stale")
        elif current_evidence(tx, incident["evidence_id"], table["table_id"]) is None:
            invalidate_cue(tx, incident, "stale")
        elif table["occupancy"] == "occupied" and incident.get("confirmed_vacancy_event_id"):
            invalidate_cue(tx, incident, "guest_returned")
        elif table["occupancy"] == "vacant" and "confirmed_vacancy_event_id" not in incident:
            for event in tx.events:
                if (event["type"] == "table_state_changed" and event["payload"]["table_id"] == table["table_id"]
                        and event["payload"]["occupancy"] == "vacant"):
                    incident["confirmed_vacancy_event_id"] = event["event_id"]
                    break


def incident_for(tx, incident_id, table_id):
    if incident_id is None:
        return None
    incident = by_id(tx, "incidents", "incident_id", incident_id)
    if incident is None or incident["kind"] != "likely_departure" or incident["table_id"] != table_id:
        raise Rejected("invalid_incident")
    if incident["status"] != "open":
        raise Rejected(incident["status"] if incident["status"] in ("expired", "invalidated") else "obsolete")
    return incident
