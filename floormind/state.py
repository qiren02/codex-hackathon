"""Session storage, transactions, and the ordered event log."""

import json
import re
import sqlite3
from contextlib import contextmanager
from copy import deepcopy
from datetime import UTC, datetime
from hashlib import sha256
from pathlib import Path
from threading import RLock
from uuid import uuid4


FRAME_HASH_FIELDS = ("frame_hash", "frame_sha256", "pixel_hash")
SESSION_TABLES = ("aliases", "commands", "evidence", "frame_identities", "frames", "events", "sessions")


def utc_now():
    return datetime.now(UTC)


def timestamp(value):
    return value.astimezone(UTC).isoformat().replace("+00:00", "Z")


class Rejected(Exception):
    def __init__(self, *reasons, event="command_rejected", **payload):
        super().__init__(*reasons)
        self.reasons = list(reasons)
        self.event = event
        self.payload = payload


class CommitRejected(Rejected):
    """The clock advanced past a deadline or feed freshness gate."""


class Store:
    def __init__(self, path, clock=utc_now):
        self.path = str(path)
        self.clock = clock
        self.lock = RLock()
        self.memory = self.path == ":memory:"
        if self.memory:
            self.path = f"file:{uuid4().hex}?mode=memory&cache=shared"
            self._memory_connection = self.open()

    def open(self):
        db = sqlite3.connect(self.path, timeout=10, isolation_level=None, uri=self.memory)
        db.row_factory = sqlite3.Row
        return db

    @contextmanager
    def connect(self):
        if not self.memory:
            Path(self.path).parent.mkdir(parents=True, exist_ok=True)
        db = self.open()
        try:
            db.executescript(
                """
                CREATE TABLE IF NOT EXISTS sessions (
                    sequence INTEGER PRIMARY KEY, session_id TEXT UNIQUE NOT NULL,
                    state TEXT NOT NULL, runtime TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS commands (
                    session_id TEXT NOT NULL, command_id TEXT NOT NULL,
                    status INTEGER NOT NULL, body TEXT NOT NULL,
                    PRIMARY KEY (session_id, command_id)
                );
                CREATE TABLE IF NOT EXISTS events (
                    session_id TEXT NOT NULL, cursor INTEGER NOT NULL, event TEXT NOT NULL,
                    PRIMARY KEY (session_id, cursor)
                );
                CREATE TABLE IF NOT EXISTS aliases (
                    session_id TEXT NOT NULL, namespace TEXT NOT NULL, key TEXT NOT NULL,
                    response TEXT NOT NULL, PRIMARY KEY (session_id, namespace, key)
                );
                CREATE TABLE IF NOT EXISTS frames (
                    session_id TEXT NOT NULL, segment_id TEXT NOT NULL, frame_index INTEGER NOT NULL,
                    metadata TEXT NOT NULL, image BLOB NOT NULL,
                    PRIMARY KEY (session_id, segment_id, frame_index)
                );
                CREATE TABLE IF NOT EXISTS frame_identities (
                    session_id TEXT NOT NULL, camera_id TEXT NOT NULL, segment_id TEXT NOT NULL,
                    frame_index INTEGER NOT NULL, metadata TEXT NOT NULL,
                    PRIMARY KEY (session_id, camera_id, segment_id, frame_index)
                );
                CREATE TABLE IF NOT EXISTS evidence (
                    session_id TEXT NOT NULL, evidence_id TEXT NOT NULL,
                    metadata TEXT NOT NULL, crop BLOB NOT NULL,
                    PRIMARY KEY (session_id, evidence_id)
                );
                """
            )
            yield db
        finally:
            db.close()

    @contextmanager
    def transaction(self, *, received_at=None):
        with self.lock, self.connect() as db:
            # In rollback-journal mode, acquire the lock needed to commit before
            # reading state. A reader must not delay an already-validated assignment.
            db.execute("BEGIN EXCLUSIVE")
            row = db.execute("SELECT * FROM sessions ORDER BY sequence DESC LIMIT 1").fetchone()
            tx = Transaction(db, self.clock, row, received_at=received_at)
            try:
                yield tx
                if db.in_transaction:
                    tx.persist()
                    db.commit()
            except BaseException:
                db.rollback()
                raise

    def migrate_venue_codename(self, former_id_digest, venue_id):
        with self.transaction() as tx:
            rows = tx.db.execute("SELECT session_id, state FROM sessions").fetchall()
            for row in rows:
                former_id = json.loads(row["state"])["venue_id"]
                if sha256(former_id.encode()).hexdigest() != former_id_digest:
                    continue

                former_name = former_id.removeprefix("venue_")
                current_name = venue_id.removeprefix("venue_")

                def update_name(value):
                    return re.sub(re.escape(former_name), lambda match: (
                        current_name.title() if match[0].istitle() else
                        current_name.upper() if match[0].isupper() else current_name
                    ), value, flags=re.IGNORECASE)

                # Preserve revisions, event cursors, evidence blobs and per-session IDs.
                text_fields = {
                    "sessions": ("state", "runtime"), "commands": ("body",), "events": ("event",),
                    "aliases": ("key", "response"), "frames": ("metadata",),
                    "frame_identities": ("camera_id", "metadata"), "evidence": ("metadata",),
                }
                for table, columns in text_fields.items():
                    fields = ", ".join(columns)
                    assignments = ", ".join(f"{column} = ?" for column in columns)
                    records = tx.db.execute(
                        f"SELECT rowid AS stored_row, {fields} FROM {table} WHERE session_id = ?", (row["session_id"],)
                    ).fetchall()
                    for record in records:
                        updated = tuple(update_name(record[column]) for column in columns)
                        if updated != tuple(record[column] for column in columns):
                            tx.db.execute(f"UPDATE {table} SET {assignments} WHERE rowid = ?",
                                          (*updated, record["stored_row"]))


class Transaction:
    def __init__(self, db, clock, row=None, *, received_at=None):
        self.db = db
        self.clock = clock
        self.now = clock()
        self.received_at = self.now if received_at is None else received_at
        self.requires_playing_feed = False
        self.assignment_deadline = None
        self.state = json.loads(row["state"]) if row else None
        self.runtime = json.loads(row["runtime"]) if row else {}
        self.events = []
        self.changed = False
        self.new_session = False
        self._original_state = json.dumps(self.state)
        self._original_runtime = json.dumps(self.runtime)

    @property
    def session_id(self):
        return self.state["session_id"] if self.state else None

    def delete_other_demo_sessions(self):
        for table in SESSION_TABLES:
            self.db.execute(f"DELETE FROM {table} WHERE session_id <> ?", (self.session_id,))

    def discard_demo_session(self, session_id):
        for table in SESSION_TABLES:
            self.db.execute(f"DELETE FROM {table} WHERE session_id = ?", (session_id,))

    @property
    def revision(self):
        if self.state is None:
            return 0
        if self.new_session:
            return 1
        return self.state["revision"] + int(self.dirty)

    @property
    def dirty(self):
        return (
            self.changed
            or bool(self.events)
            or json.dumps(self.state) != self._original_state
            or json.dumps(self.runtime) != self._original_runtime
        )

    def table(self, table_id):
        for table in self.state["tables"]:
            if table["table_id"] == table_id:
                return table
        raise Rejected("unknown_table")

    def next_id(self, prefix):
        counters = self.runtime.setdefault("counters", {})
        counters[prefix] = counters.get(prefix, 0) + 1
        return f"{prefix}_{counters[prefix]:02d}"

    def emit(self, kind, actor, provenance, payload, video_time_s=None, *, event_id=None,
             include_commit_time=False):
        self.events.append({
            "type": kind,
            "event_id": event_id,
            "include_commit_time": include_commit_time,
            "actor": actor,
            "provenance": provenance,
            "payload": payload,
            "video_time_s": self.state["video_time_s"] if video_time_s is None else video_time_s,
        })

    def bump(self, stamp):
        self.state["stamps"][stamp] += 1
        self.mark_operational_change()

    def mark_operational_change(self, table_id=None):
        self.runtime["operational_rev"] += 1
        ranking = self.state["ranking"]
        if ranking is None or ranking["status"] == "stale":
            return
        table_dependencies = ranking.get("depends_on", {}).get("table_rev")
        if table_id and table_dependencies is not None and table_id not in table_dependencies:
            return
        ranking["status"] = "stale"
        self.emit("ranking_stale", "system", "inferred", {"decision_id": ranking["decision_id"]})

    def recalled(self, namespace, key):
        row = self.db.execute(
            "SELECT response FROM aliases WHERE session_id=? AND namespace=? AND key=?",
            (self.session_id, namespace, key),
        ).fetchone()
        return json.loads(row["response"]) if row else None

    def remember(self, namespace, key, response):
        self.db.execute(
            "INSERT INTO aliases VALUES (?, ?, ?, ?)",
            (self.session_id, namespace, key, json.dumps({**response, "revision": self.revision})),
        )

    def response(self, session_id, command_id):
        row = self.db.execute(
            "SELECT status, body FROM commands WHERE session_id=? AND command_id=?",
            (session_id, command_id),
        ).fetchone()
        return (row["status"], json.loads(row["body"])) if row else None

    def record_response(self, session_id, command_id, status, response):
        self.db.execute(
            "INSERT INTO commands VALUES (?, ?, ?, ?)",
            (session_id, command_id, status, json.dumps(response)),
        )

    def check_assignment_deadline(self):
        now = self.clock()
        if self.assignment_deadline is not None and now >= self.assignment_deadline:
            raise CommitRejected("expired")
        return now

    @contextmanager
    def command(self, *, validate_playing_feed):
        state = json.dumps(self.state)
        runtime = json.dumps(self.runtime)
        events = deepcopy(self.events)
        changed = self.changed
        self.db.execute("SAVEPOINT command")
        try:
            yield
            if self.requires_playing_feed:
                # Keep the snapshot, events and response provisional until the
                # last wall-clock check before commit.
                self.persist()
                validate_playing_feed(self, self.check_assignment_deadline())
                self.db.commit()
        except Rejected:
            self.db.execute("ROLLBACK TO command")
            self.state = json.loads(state)
            self.runtime = json.loads(runtime)
            self.events = events
            self.changed = changed
            raise
        finally:
            self.requires_playing_feed = False
            self.assignment_deadline = None
            if self.db.in_transaction:
                self.db.execute("RELEASE command")

    def evidence_record(self, evidence_id):
        return self.db.execute(
            "SELECT metadata, crop FROM evidence WHERE session_id=? AND evidence_id=?",
            (self.session_id, evidence_id),
        ).fetchone()

    def evidence(self, evidence_id):
        row = self.evidence_record(evidence_id)
        if row is None:
            return None
        metadata = json.loads(row["metadata"])
        metadata["repeated_frame"] = self.repeated_frame(
            metadata["segment_id"], metadata["frame_index"], metadata["video_time_s"], metadata["pixel_hash"],
        )
        return metadata

    def known_repeat(self, index, video_time):
        repeats = self.runtime.get("repeated_feed_frames", {})
        return repeats.get(str(index)) == video_time if index is not None else video_time in repeats.values()

    def repeated_frame(self, segment_id, index, video_time, pixel_hash):
        if segment_id == self.state["segment_id"] and self.known_repeat(index, video_time):
            return True
        if self.runtime.get("registered_hashes_indexed"):
            return False
        # Evidence lookups must still reject repeats before a legacy session's first frame write.
        return self.db.execute(
            """
            SELECT 1 FROM frames
            WHERE session_id=? AND segment_id=?
              AND (json_extract(metadata, '$.video_time_s'), frame_index) < (?, ?)
              AND json_extract(metadata, '$.pixel_hash')=?
            LIMIT 1
            """,
            (self.session_id, segment_id, video_time, index, pixel_hash),
        ).fetchone() is not None

    def registered_frames(self):
        rows = self.db.execute(
            "SELECT frame_index, metadata FROM frames WHERE session_id=? AND segment_id=?",
            (self.session_id, self.state["segment_id"]),
        )
        for row in rows:
            yield {"frame_index": row["frame_index"], **json.loads(row["metadata"])}

    def frame(self, segment_id, index):
        return self.db.execute(
            "SELECT metadata, image FROM frames WHERE session_id=? AND segment_id=? AND frame_index=?",
            (self.session_id, segment_id, index),
        ).fetchone()

    def remember_frame(self, frame):
        index = frame["frame_index"]
        if index is None:
            return
        identity = (self.session_id, self.runtime["camera"]["camera_id"], self.state["segment_id"], index)
        row = self.db.execute(
            """SELECT metadata FROM frame_identities
            WHERE session_id=? AND camera_id=? AND segment_id=? AND frame_index=?""",
            identity,
        ).fetchone()
        metadata = {key: frame[key] for key in ("video_time_s", *FRAME_HASH_FIELDS) if key in frame}
        if row:
            previous = json.loads(row["metadata"])
        else:
            # Older sessions can already have indexed readings without an identity row.
            recent = (self.runtime["feed_frame"], *self.runtime["table_frames"].values())
            previous = next((reading for reading in recent if reading and reading["frame_index"] == index), {})
            repeated_at = self.runtime.get("repeated_feed_frames", {}).get(str(index))
            if not previous and repeated_at is not None:
                previous = {"video_time_s": repeated_at}
        if any(key in previous and previous[key] != value for key, value in metadata.items()):
            raise Rejected("frame_identity_conflict")
        merged = {**{key: previous[key] for key in FRAME_HASH_FIELDS if key in previous}, **metadata}
        if row is None or merged != previous:
            self.db.execute("INSERT OR REPLACE INTO frame_identities VALUES (?, ?, ?, ?, ?)",
                            (*identity, json.dumps(merged)))
        frame.update(merged)

    def read_events(self, after, limit):
        self.flush_events()
        rows = self.db.execute(
            "SELECT event FROM events WHERE session_id=? AND cursor>? ORDER BY cursor LIMIT ?",
            (self.session_id, after, limit),
        )
        return [json.loads(row["event"]) for row in rows]

    def persist(self):
        if not self.dirty or self.state is None:
            return
        self.state["revision"] = self.revision
        encoded = (json.dumps(self.state), json.dumps(self.runtime))
        if self.new_session:
            self.db.execute(
                "INSERT INTO sessions(session_id, state, runtime) VALUES (?, ?, ?)",
                (self.session_id, *encoded),
            )
        else:
            self.db.execute(
                "UPDATE sessions SET state=?, runtime=? WHERE session_id=?",
                (*encoded, self.session_id),
            )
        self.flush_events()

    def flush_events(self):
        uncommitted = [event for event in self.events if "cursor" not in event]
        if not uncommitted:
            return
        last = self.db.execute(
            "SELECT COALESCE(MAX(cursor), 0) FROM events WHERE session_id=?", (self.session_id,)
        ).fetchone()[0]
        committed_at = timestamp(self.clock())
        received_at = timestamp(self.received_at)
        for cursor, event in enumerate(uncommitted, start=last + 1):
            if event.pop("include_commit_time"):
                event["payload"]["committed_at"] = committed_at
            event.update(
                cursor=cursor,
                event_id=event["event_id"] or f"evt_{uuid4().hex[:16]}",
                session_id=self.session_id,
                venue_id=self.state["venue_id"],
                segment_id=self.state["segment_id"],
                received_at=received_at,
                committed_at=committed_at,
            )
            self.db.execute("INSERT INTO events VALUES (?, ?, ?)", (self.session_id, cursor, json.dumps(event)))


def new_session(tx, layout, body, replay):
    mode = body["mode"]
    at = timestamp(tx.now)
    while True:
        session_id = f"ses_{tx.now.astimezone(UTC):%Y%m%dT%H%M%S}_{uuid4().hex[:4]}"
        existing = tx.db.execute("SELECT 1 FROM sessions WHERE session_id=?", (session_id,)).fetchone()
        if existing is None:
            break
    tx.state = {
        "type": "snapshot",
        "replay_id": replay["replay_id"] if replay else None,
        "session_id": session_id,
        "revision": 0,
        "venue_id": layout["venue_id"],
        "segment_id": replay["segment_id"] if replay else "seg_1",
        "mode": mode,
        "footage_kind": layout["camera"]["footage_kind"] if replay else "none",
        "video_time_s": 0,
        "feed": {
            "status": "playing",
            "last_new_frame_video_s": None,
            "last_new_frame_at": None,
            "worker_heartbeat_at": None,
            "worker_heartbeat_age_s": None,
            "playback_speed": 1.0,
        },
        "dispatch_hold": {"hold": body["initial_dispatch_hold"], "reason": None, "changed_at": at},
        "stamps": {"demand_rev": 0, "staff_rev": 0, "candidate_rev": 0},
        "agent": {"status": "idle", "detail": None, "updated_at": at},
        "tables": [new_table(table, mode) for table in layout["tables"]],
        "incidents": [],
        "decisions": [],
        "waiting_parties": [],
        "guest_requests": [],
        "staff": [],
        "candidates": [],
        "tasks": [],
        "ranking": None,
        "owner_summary": {"status": "unavailable"},
    }
    tx.runtime = {
        "label": body["label"],
        "started_at": at,
        "camera": layout["camera"],
        "staff_roles": layout["staff_roles"],
        "operational_rev": 0,
        "counters": {},
        "table_frames": {},
        "feed_frame": None,
        "seen_feed_hashes": {},
        "registered_hashes_indexed": True,
        "playing_since": at,
        "last_frame_change_at": None,
    }
    tx.new_session = True
    tx.emit(
        "session_started", "operator", "external",
        {"mode": mode, "replay_id": tx.state["replay_id"], "label": body["label"]},
    )


def new_table(table, mode):
    monitored = table["monitored"]
    return {
        "table_id": table["table_id"],
        "label": table["label"],
        "capacity": table["capacity"],
        "monitored": monitored,
        "occupancy": "unknown",
        "occupant_count": None,
        "readiness": "unknown",
        "perception_state": "unknown",
        "operational_status": None,
        "reason": "not_monitored" if mode == "replay" and not monitored else None,
        "confidence": None,
        "provenance": "inferred",
        "state_since_video_s": 0,
        "last_reliable_video_s": None,
        "stale": False,
        "table_rev": 0,
        "evidence_id": None,
        "evidence_crop_url": None,
        "open_incident_ids": [],
        "open_candidate_ids": [],
        "open_task_ids": [],
    }
