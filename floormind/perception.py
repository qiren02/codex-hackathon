"""Source-time table reduction and wall-time feed health."""

import hashlib
import json
from datetime import datetime

from .evidence import valid_index, valid_time, validate_source
from .state import FRAME_HASH_FIELDS, Rejected, timestamp


FEED_LOSS = {"frozen": "feed_frozen", "worker_down": "worker_down", "ended": "feed_ended"}
BLOCKED_VIEW = ("view_blocked", "tabletop_blocked", *FEED_LOSS.values(), "stale")
WORKER_HEARTBEAT_TIMEOUT_S = 10


def seconds_since(now, at):
    return (now - datetime.fromisoformat(at)).total_seconds()


def set_feed_status(tx, status):
    feed = tx.state["feed"]
    if feed["status"] == status:
        return
    previous = feed["status"]
    feed["status"] = status
    tx.emit("feed_status_changed", "system", "inferred", {"status": status, "previous": previous})
    for table in tx.state["tables"]:
        if status == "paused":
            table["stale"] = True
        elif status in FEED_LOSS:
            unknown_table(tx, table, FEED_LOSS[status])


def table_state(occupancy, readiness):
    if occupancy == "occupied":
        return "occupied"
    if occupancy == "vacant" and readiness in ("ready", "needs_clearing"):
        return readiness
    return "unknown"


def observation_timings(body):
    timings = body.get("timings")
    return {"timings": timings} if isinstance(timings, dict) and timings else {}


def publish_table(tx, table, fields, actor, video_time, *, event_id=None, event_fields=None):
    facts_changed = any(table[key] != fields[key] for key in ("occupancy", "readiness"))
    old_facts = {key: table[key] for key in ("occupancy", "readiness", "occupant_count")}
    table.update(fields)
    if facts_changed:
        table["table_rev"] += 1
        table["state_since_video_s"] = video_time
    if facts_changed or any(table[key] != value for key, value in old_facts.items()):
        payload = {**table, **(event_fields or {})}
        tx.emit("table_state_changed", actor, table["provenance"], payload, video_time, event_id=event_id)
    if facts_changed:
        tx.mark_operational_change(table["table_id"])
    return facts_changed or old_facts["occupant_count"] != table["occupant_count"]


def unknown_table(tx, table, reason, *, video_time=None):
    if tx.state["mode"] == "replay" and not table["monitored"]:
        return
    video_time = tx.state["video_time_s"] if video_time is None else video_time
    feed_frame = tx.runtime["feed_frame"]
    index = feed_frame["frame_index"] if feed_frame and feed_frame["video_time_s"] == video_time else None
    invalidations = tx.runtime.setdefault("table_invalidation_frames", {})
    previous = invalidations.get(table["table_id"])
    if reason != "stale" or previous is None or video_time > previous["video_time_s"]:
        invalidations[table["table_id"]] = {"video_time_s": video_time, "frame_index": index, "reason": reason}
    # The last image remains inspectable as historical evidence, but is never fresh.
    publish_table(tx, table, {
        "occupancy": "unknown", "occupant_count": None, "readiness": "unknown",
        "perception_state": "unknown", "reason": reason, "confidence": None,
        "provenance": "inferred", "stale": True,
    }, "system", video_time)


def check_table_freshness(tx):
    if tx.state["feed"]["status"] != "playing":
        return
    for table in tx.state["tables"]:
        if table["stale"] and table["reason"] == "stale":
            continue
        last_reliable = table["last_reliable_video_s"]
        if last_reliable is not None and tx.state["video_time_s"] - last_reliable > 15:
            unknown_table(tx, table, "stale")


def feed_wall_status(tx, now):
    feed = tx.state["feed"]
    if feed["status"] == "ended":
        return "ended"
    last_contact = feed["worker_heartbeat_at"] or tx.runtime["started_at"]
    if seconds_since(now, last_contact) >= WORKER_HEARTBEAT_TIMEOUT_S:
        return "worker_down"
    if tx.runtime.get("playback", "playing") == "paused":
        return "paused"
    last_frame_change = tx.runtime["last_frame_change_at"] or tx.runtime["playing_since"]
    # Frames from before a pause or a playback-speed change do not spend the new window.
    last_activity = max(datetime.fromisoformat(last_frame_change), datetime.fromisoformat(tx.runtime["playing_since"]))
    if feed["worker_heartbeat_at"] and (now - last_activity).total_seconds() >= 5 / feed["playback_speed"]:
        return "frozen"
    return feed["status"]


def check_feed_wall_time(tx):
    if tx.state is not None:
        set_feed_status(tx, feed_wall_status(tx, tx.now))


def projected_state(tx):
    feed = tx.state["feed"]
    heartbeat_at = feed["worker_heartbeat_at"]
    return {
        **tx.state, "revision": tx.revision,
        "feed": {**feed, "worker_heartbeat_age_s": seconds_since(tx.now, heartbeat_at) if heartbeat_at else None},
    }


def newer_frame(candidate, previous):
    if previous is None:
        return True
    if candidate["video_time_s"] <= previous["video_time_s"]:
        return False
    index, previous_index = candidate["frame_index"], previous["frame_index"]
    if index is not None and previous_index is not None and index <= previous_index:
        return False
    for field in FRAME_HASH_FIELDS:
        if candidate.get(field) and candidate[field] == previous.get(field):
            return False
    return True


def after_invalidation(frame, invalidation):
    if newer_frame(frame, invalidation):
        return True
    # The advancing frame that ages a table out can itself carry a reliable reading.
    index = invalidation["frame_index"]
    return (
        invalidation["reason"] == "stale"
        and frame["video_time_s"] == invalidation["video_time_s"]
        and (index is None or frame["frame_index"] in (None, index))
    )


def invalidate_repeated_readings(tx, index, video_time):
    for table in tx.state["tables"]:
        reading = tx.runtime["table_frames"].get(table["table_id"])
        if not reading or reading["video_time_s"] != video_time or reading["frame_index"] not in (None, index):
            continue
        if table["last_reliable_video_s"] == video_time:
            table["last_reliable_video_s"] = None
        if not table["stale"] or table["occupancy"] != "unknown":
            unknown_table(tx, table, "view_blocked", video_time=video_time)


def mark_repeated_frame(tx, index, video_time):
    if index is not None and not tx.known_repeat(index, video_time):
        tx.runtime.setdefault("repeated_feed_frames", {})[str(index)] = video_time
        invalidate_repeated_readings(tx, index, video_time)


def index_frame_hashes(tx, frame):
    index, video_time = frame["frame_index"], frame["video_time_s"]
    identity = [index, video_time]
    seen = tx.runtime["seen_feed_hashes"]
    repeated = False
    # Each hash channel identifies its earliest source frame, even when hashes
    # arrive after newer frames or add information to a known repeat.
    for field in FRAME_HASH_FIELDS:
        if not frame.get(field):
            continue
        key = f"{field}:{frame[field]}"
        earliest = seen.get(key)
        if earliest is None:
            seen[key] = identity
        elif earliest != identity:
            earliest_index, earliest_time = earliest
            if (video_time, index) < (earliest_time, earliest_index):
                seen[key] = identity
                mark_repeated_frame(tx, earliest_index, earliest_time)
            else:
                repeated = True
    if repeated:
        mark_repeated_frame(tx, index, video_time)
    return repeated or tx.known_repeat(index, video_time)


def feed_advances(tx):
    if "feed_advances" not in tx.runtime:
        # An existing session may only have the latest advance recorded.
        frame = tx.runtime["feed_frame"]
        at = tx.runtime["last_frame_change_at"]
        tx.runtime["feed_advances"] = [[frame["frame_index"], frame["video_time_s"], at]] if frame and at else []
    return tx.runtime["feed_advances"]


def update_last_new_frame(tx, advances):
    _, video_time, at = advances[-1] if advances else (None, None, None)
    tx.state["feed"].update(last_new_frame_video_s=video_time, last_new_frame_at=at)
    tx.runtime["last_frame_change_at"] = at


def reconcile_frame_hashes(tx, frame):
    if not tx.runtime.get("registered_hashes_indexed"):
        # An existing session may have JPEGs registered before hashes were indexed on registration.
        for registered in tx.registered_frames():
            index_frame_hashes(tx, registered)
        tx.runtime["registered_hashes_indexed"] = True
    repeated = index_frame_hashes(tx, frame)
    advances = feed_advances(tx)
    advance_count = len(advances)
    while advances and tx.known_repeat(*advances[-1][:2]):
        advances.pop()
    if len(advances) != advance_count:
        # Keep the source cursor monotonic when correcting the last good frame.
        update_last_new_frame(tx, advances)
    return repeated


def register_feed_frame(tx, frame, *, advance=True):
    if reconcile_frame_hashes(tx, frame):
        return "repeated"
    if not advance:
        return "unchanged"
    return advance_feed_frame(tx, frame)


def advance_feed_frame(tx, frame):
    previous = tx.runtime["feed_frame"]
    index, video_time = frame["frame_index"], frame["video_time_s"]
    advances = feed_advances(tx)
    if not newer_frame(frame, previous):
        if previous["video_time_s"] == video_time and previous["frame_index"] in (None, index):
            previous["frame_index"] = index
            if advances and advances[-1][1] == video_time:
                advances[-1][0] = index
            for field in FRAME_HASH_FIELDS:
                if field in frame:
                    previous.setdefault(field, frame[field])
        return "unchanged"
    tx.runtime["feed_frame"] = frame
    tx.state["video_time_s"] = max(tx.state["video_time_s"], video_time)
    advances.append([index, video_time, timestamp(tx.now)])
    update_last_new_frame(tx, advances)
    return "advanced"


def add_registered_frame_metadata(tx, frame):
    index = frame["frame_index"]
    if index is None:
        return
    segment_id = tx.state["segment_id"]
    stored_frame = tx.frame(segment_id, index)
    if stored_frame is None:
        return
    metadata = json.loads(stored_frame["metadata"])
    if metadata["video_time_s"] != frame["video_time_s"]:
        raise Rejected("frame_identity_conflict")
    if "frame_sha256" in frame and frame["frame_sha256"] != metadata["frame_sha256"]:
        raise Rejected("frame_identity_conflict")
    frame.update(metadata)


def heartbeat(tx, body):
    video_time = body.get("video_time_s")
    index = body.get("frame_index")
    playback = body.get("playback")
    speed = body.get("playback_speed")
    if body.get("segment_id") != tx.state["segment_id"]:
        raise Rejected("unexpected_segment")
    if playback not in ("playing", "paused", "ended") or not valid_time(speed) or speed <= 0:
        raise Rejected("invalid_playback")
    if not valid_time(video_time) or not valid_index(index):
        raise Rejected("invalid_frame")
    feed = tx.state["feed"]
    if feed["status"] == "ended" and playback != "ended":
        raise Rejected("feed_ended")

    frame = {"video_time_s": video_time, "frame_index": index}
    for field in ("frame_hash", "frame_sha256"):
        value = body.get(field)
        if value is not None:
            if not isinstance(value, str) or not value or len(value) > 128:
                raise Rejected("invalid_frame_hash")
            frame[field] = value
    add_registered_frame_metadata(tx, frame)
    tx.remember_frame(frame)

    at = timestamp(tx.now)
    was_paused = tx.runtime.get("playback") == "paused"
    speed_changed = feed["playback_speed"] != speed
    feed.update(worker_heartbeat_at=at, playback_speed=speed)
    tx.runtime["playback"] = playback
    if playback in ("paused", "ended"):
        register_feed_frame(tx, frame, advance=False)
        set_feed_status(tx, playback)
    else:
        if was_paused or speed_changed:
            tx.runtime["playing_since"] = at
        frame_result = register_feed_frame(tx, frame)
        if frame_result == "advanced" or was_paused or feed["status"] == "worker_down":
            set_feed_status(tx, "playing")
        check_feed_wall_time(tx)
        check_table_freshness(tx)
    return {"status": feed["status"]}


def observation_frame(tx, table, body, video_time):
    evidence_id = body.get("evidence_id")
    if evidence_id is not None:
        if not isinstance(evidence_id, str):
            raise Rejected("unknown_evidence")
        evidence = tx.evidence(evidence_id)
        if evidence is None:
            raise Rejected("unknown_evidence")
        if evidence["table_id"] != table["table_id"] or evidence["video_time_s"] != video_time:
            raise Rejected("evidence_binding_mismatch")
        if any(key in body and body[key] != evidence[key] for key in ("frame_index", "segment_id", "camera_id")):
            raise Rejected("evidence_binding_mismatch")
        frame = {
            key: evidence[key]
            for key in ("video_time_s", "frame_index", "pixel_hash", "frame_sha256")
        }
    else:
        index = body.get("frame_index")
        if index is not None and not valid_index(index):
            raise Rejected("invalid_frame")
        feed_frame = tx.runtime["feed_frame"]
        if feed_frame and feed_frame["video_time_s"] == video_time and index in (None, feed_frame["frame_index"]):
            frame = feed_frame.copy()
        else:
            frame = {"video_time_s": video_time, "frame_index": index}
        add_registered_frame_metadata(tx, frame)
    tx.remember_frame(frame)
    return frame


def table_observation(tx, body):
    table = tx.table(body.get("table_id"))
    if tx.state["mode"] == "replay" and not table["monitored"]:
        raise Rejected("not_monitored")
    if body.get("segment_id", tx.state["segment_id"]) != tx.state["segment_id"]:
        raise Rejected("unexpected_segment")
    if body.get("camera_id", tx.runtime["camera"]["camera_id"]) != tx.runtime["camera"]["camera_id"]:
        raise Rejected("unknown_camera")
    feed = tx.state["feed"]
    if feed["status"] in ("paused", "worker_down", "ended"):
        raise Rejected({
            "paused": "feed_paused", "worker_down": "worker_down", "ended": "feed_ended",
        }[feed["status"]])

    video_time = body.get("video_time_s")
    occupancy = body.get("occupancy")
    readiness = body.get("readiness")
    count = body.get("occupant_count")
    reason = body.get("reason")
    confidence = body.get("confidence")
    if not valid_time(video_time) or occupancy not in ("occupied", "vacant", "unknown"):
        raise Rejected("invalid_table_observation")
    if not isinstance(reason, str) or not reason or (confidence is not None and
            (not valid_time(confidence) or confidence > 1)):
        raise Rejected("invalid_table_observation")
    if readiness not in ("ready", "needs_clearing", "unknown", None):
        raise Rejected("invalid_readiness")
    if count is not None and (type(count) is not int or count < 0):
        raise Rejected("invalid_occupant_count")
    if occupancy == "unknown" or reason == "view_blocked":
        occupancy, count, readiness = "unknown", None, "unknown"
    elif occupancy == "occupied":
        if count == 0 or readiness not in ("unknown", None):
            raise Rejected("invalid_table_observation")
    elif (count is not None and count != 0) or readiness is None:
        raise Rejected("invalid_table_observation")
    if occupancy == "vacant" and reason == "tabletop_blocked":
        readiness = "unknown"
    if tx.state["mode"] == "replay" and tx.runtime["camera"]["readiness_mode"] == "off":
        readiness = None if occupancy == "occupied" and readiness is None else "unknown"
        if (occupancy == "vacant" and reason != "tabletop_blocked") or (occupancy == "occupied" and reason in (
            "tabletop_clear", "dishes_detected", "dishes_unsure",
        )):
            reason = "readiness_not_assessed"

    frame = observation_frame(tx, table, body, video_time)
    repeated = reconcile_frame_hashes(tx, frame)
    check_feed_wall_time(tx)
    record = tx.runtime["table_frames"]
    table_id = table["table_id"]
    previous = record.get(table_id)
    invalidated_at = tx.runtime.get("table_invalidation_frames", {}).get(table_id)
    if invalidated_at is None and table["stale"] and table["reason"] in (*FEED_LOSS.values(), "stale"):
        invalidated_at = {
            "video_time_s": table["state_since_video_s"], "frame_index": None, "reason": table["reason"],
        }
    evidence_id = body.get("evidence_id")
    ignored = {"table_id": table_id, "result": "ignored", "table_rev": table["table_rev"]}
    if (repeated or not newer_frame(frame, previous)
            or not after_invalidation(frame, invalidated_at)
            or tx.state["video_time_s"] - video_time > 15
            or (feed["status"] == "frozen" and not newer_frame(frame, tx.runtime["feed_frame"]))):
        return ignored

    frame_result = advance_feed_frame(tx, frame)
    if frame_result == "advanced" and feed["status"] == "frozen":
        set_feed_status(tx, "playing")
    record[table_id] = frame
    facts = {"occupancy": occupancy, "occupant_count": count, "readiness": readiness}
    crop_id = evidence_id
    if (crop_id is None and occupancy != "unknown" and reason not in BLOCKED_VIEW
            and not table["stale"] and table["reason"] not in BLOCKED_VIEW
            and all(table[key] == value for key, value in facts.items())):
        crop_id = table["evidence_id"]
    fields = {
        **facts,
        "perception_state": table_state(occupancy, readiness), "reason": reason,
        "confidence": confidence, "provenance": body["provenance"], "stale": False,
        "evidence_id": crop_id,
        "evidence_crop_url": f"/evidence/{crop_id}/crop.jpg" if crop_id else None,
    }
    if occupancy != "unknown":
        fields["last_reliable_video_s"] = video_time
    identity = json.dumps([tx.session_id, table_id, frame["frame_index"], video_time])
    event_id = f"evt_{hashlib.sha256(identity.encode()).hexdigest()[:16]}"
    timings = observation_timings(body)
    changed = publish_table(tx, table, fields, body["actor"], video_time, event_id=event_id, event_fields=timings)
    if evidence_id and readiness == "ready" and reason != "tabletop_blocked":
        ready_evidence = tx.runtime.setdefault("ready_evidence", {})
        previous_ready = ready_evidence.get(table_id, {})
        ready_evidence[table_id] = {
            ref: reading for ref, reading in previous_ready.items()
            if reading["table_rev"] == table["table_rev"] and video_time - reading["video_time_s"] <= 15
        }
        ready_evidence[table_id][evidence_id] = {"table_rev": table["table_rev"], "video_time_s": video_time}
    elif reason == "tabletop_blocked":
        tx.runtime.get("ready_evidence", {}).pop(table_id, None)
    awaiting_outcome = any(table[key] for key in ("open_incident_ids", "open_candidate_ids", "open_task_ids"))
    awaiting_outcome = awaiting_outcome or any(
        task["table_id"] == table_id and task["task_type"] == "readiness_check"
        and task["status"] == "completed" and task["physical_outcome"]["status"] == "pending"
        for task in tx.state["tasks"]
    )
    if not changed and occupancy != "unknown" and evidence_id and awaiting_outcome:
        projection = {key: table[key] for key in (
            "table_id", "capacity", "occupancy", "readiness", "operational_status", "reason",
            "stale", "provenance", "table_rev", "evidence_id", "last_reliable_video_s",
        )}
        tx.emit("table_evidence_refreshed", body["actor"], body["provenance"], {
            "table_id": table_id, "table_rev": table["table_rev"], "evidence_id": evidence_id,
            "table": projection, **timings,
        }, video_time)
    check_table_freshness(tx)
    return {"table_id": table_id, "result": "changed" if changed else "refreshed", "table_rev": table["table_rev"]}


def observe(tx, body, additional_handlers):
    validate_source(tx, body)
    kind = body.get("kind")
    if kind == "heartbeat":
        return heartbeat(tx, body)
    if kind == "table_observation":
        identifier = body.get("observation_id")
        if identifier is None:
            return table_observation(tx, body)
        if not isinstance(identifier, str) or not identifier.startswith("obs_") or len(identifier) <= 4:
            raise Rejected("invalid_observation_id")
        recalled = tx.recalled("table_observation", identifier)
        if recalled is not None:
            return recalled
        result = table_observation(tx, body)
        tx.remember("table_observation", identifier, result)
        return result
    handler = additional_handlers.get(kind) if isinstance(kind, str) else None
    if handler is None:
        raise Rejected("unknown_observation_kind")
    return handler(tx, body)
