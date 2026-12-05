"""Session-bound evidence registration and immutable image storage."""

import hashlib
import io
import json
import math
import re
from pathlib import Path

from PIL import Image, UnidentifiedImageError

from .state import Rejected


SOURCE_ACTORS = {
    "camera_real": ("perception", "observed"),
    "camera_ai_generated": ("perception", "simulation"),
    "fixture_script": ("fixture", "simulation"),
    "manual_annotation": ("fixture", "simulation"),
}


def validate_source(tx, body, source_kind=None):
    actor = body.get("actor")
    provenance = body.get("provenance")
    if tx.state["mode"] == "replay" and (provenance == "simulation" or actor == "fixture"):
        raise Rejected("simulation_not_allowed")
    expected = ("fixture", "simulation") if tx.state["mode"] == "fixture" else ("perception", "observed")
    if (actor, provenance) != expected:
        raise Rejected("invalid_provenance")
    if source_kind is not None:
        source = SOURCE_ACTORS.get(source_kind) if isinstance(source_kind, str) else None
        if source != expected:
            if tx.state["mode"] == "replay" and source and source[1] == "simulation":
                raise Rejected("simulation_not_allowed")
            raise Rejected("invalid_evidence_source")


def valid_time(value):
    return type(value) in (int, float) and 0 <= value < math.inf


def valid_index(value):
    return type(value) is int and 0 <= value <= 2**63 - 1


def evidence_file(root, filename):
    if not isinstance(filename, str) or not filename:
        raise Rejected("invalid_evidence_file")
    try:
        path = (root / Path(filename)).resolve(strict=True)
        if not path.is_relative_to(root) or not path.is_file() or path.stat().st_size > 16 * 1024 * 1024:
            raise Rejected("invalid_evidence_file")
        data = path.read_bytes()
        with Image.open(io.BytesIO(data)) as image:
            if image.format != "JPEG":
                raise Rejected("invalid_evidence_file")
            size = image.size
            if max(size) > 8192:
                raise Rejected("invalid_evidence_file")
            digest = hashlib.sha256(image.convert("RGB").tobytes()).hexdigest()
    except (OSError, RuntimeError, ValueError, Image.DecompressionBombError, UnidentifiedImageError) as error:
        raise Rejected("invalid_evidence_file") from error
    return data, size, digest


def register_evidence(tx, body, root):
    source_kind = body.get("source_kind")
    validate_source(tx, body, source_kind)
    if source_kind is None:
        raise Rejected("invalid_evidence_source")
    evidence_id = body.get("evidence_id")
    if not isinstance(evidence_id, str) or not re.fullmatch(r"evd_[0-9a-f]{16}", evidence_id):
        raise Rejected("invalid_evidence_id")
    table_id = body.get("table_id")
    tx.table(table_id)
    camera_id = body.get("camera_id")
    segment_id = body.get("segment_id")
    video_time = body.get("video_time_s")
    index = body.get("frame_index")
    if camera_id != tx.runtime["camera"]["camera_id"]:
        raise Rejected("unknown_camera")
    if segment_id != tx.state["segment_id"]:
        raise Rejected("unexpected_segment")
    if not valid_time(video_time) or not valid_index(index):
        raise Rejected("invalid_frame")

    feed_frame = tx.runtime["feed_frame"]
    if feed_frame and feed_frame["frame_index"] == index and feed_frame["video_time_s"] != video_time:
        raise Rejected("frame_identity_conflict")

    meta = {
        "session_id": tx.session_id, "venue_id": tx.state["venue_id"],
        "evidence_id": evidence_id, "table_id": table_id, "camera_id": camera_id,
        "segment_id": segment_id, "video_time_s": video_time, "frame_index": index,
        "source_kind": source_kind, "actor": body["actor"], "provenance": body["provenance"],
    }
    existing = tx.evidence(evidence_id)
    if existing:
        if any(existing[key] != value for key, value in meta.items()):
            raise Rejected("evidence_id_conflict")
        return {"evidence_id": evidence_id}

    files = body.get("files")
    if not isinstance(files, dict):
        raise Rejected("invalid_evidence_file")
    picture, frame_size, pixel_hash = evidence_file(root, files.get("frame"))
    crop, crop_size, _ = evidence_file(root, files.get("crop"))
    if any(cropped > full for cropped, full in zip(crop_size, frame_size, strict=True)):
        raise Rejected("invalid_evidence_crop")
    frame_meta = {
        "video_time_s": video_time, "frame_sha256": hashlib.sha256(picture).hexdigest(),
        "pixel_hash": pixel_hash,
    }
    frame = tx.frame(segment_id, index)
    if frame:
        if json.loads(frame["metadata"]) != frame_meta:
            raise Rejected("frame_identity_conflict")
    else:
        tx.db.execute(
            "INSERT INTO frames VALUES (?, ?, ?, ?, ?)",
            (tx.session_id, segment_id, index, json.dumps(frame_meta), picture),
        )
    tx.db.execute(
        "INSERT INTO evidence VALUES (?, ?, ?, ?)",
        (tx.session_id, evidence_id, json.dumps({**meta, **frame_meta}), crop),
    )
    tx.changed = True
    return {"evidence_id": evidence_id}
