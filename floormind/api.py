"""FloorMind's v0.8 HTTP API."""

import json
import logging
import os
import subprocess
import sys
from contextlib import asynccontextmanager
from importlib.util import find_spec
from pathlib import Path
from select import select
from threading import Thread
from urllib.parse import urlparse

from fastapi import Depends, FastAPI, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response

from .evidence import register_evidence
from .operations import register_operations
from .owner_summary import record_owner_summary
from .perception import check_feed_wall_time, feed_wall_status, observe, projected_state, reconcile_frame_hashes

from .state import CommitRejected, Rejected, Store, new_session, utc_now
from .timed_readiness import register_timed_readiness
from .world import dispatch_hold, party_input, staff_available, staff_checkin

ROOT = Path(__file__).resolve().parent.parent
# Match only databases containing the retired venue ID.
PREVIOUS_VENUE_DIGEST = "2fea2ceb9fdafe1ce93262ebc248317ef1c76328e702a03ad23ef48afa1b9ea8"


def error_response(tx, status, error, **fields):
    return JSONResponse({"error": error, "revision": tx.revision, **fields}, status_code=status)


def wrong_session(tx):
    return error_response(tx, 409, "wrong_session", current_session_id=tx.session_id)


def command_body(body: dict):
    try:
        json.dumps(body, allow_nan=False, ensure_ascii=False).encode("utf-8")
    except (TypeError, ValueError, RecursionError) as error:
        raise RequestValidationError([{
            "loc": ("body",), "type": "value_error", "msg": "Expected finite UTF-8 JSON",
        }]) from error
    return body


def create_app(db_path=None, *, clock=utc_now, venues_dir=None, evidence_root=None,
               operation_policy=None, configure=None, demo_replay_url=None):
    @asynccontextmanager
    async def lifespan(app):
        if "venue_xynese" in app.state.venues:
            app.state.store.migrate_venue_codename(PREVIOUS_VENUE_DIGEST, "venue_xynese")
        yield

    app = FastAPI(title="FloorMind", version="0.8.0", lifespan=lifespan)
    path = db_path or os.environ.get("FLOORMIND_DB", ROOT / ".floormind" / "state.sqlite3")
    app.state.store = Store(path, clock)
    app.state.observation_handlers = {}
    app.state.world_hooks = []
    app.state.venues = {
        layout["venue_id"]: layout
        for file in sorted(Path(venues_dir or ROOT / "venues").glob("*.json"))
        for layout in [json.loads(file.read_text())]
    }
    app.state.evidence_root = Path(
        evidence_root or os.environ.get("FLOORMIND_EVIDENCE_ROOT", ROOT / ".floormind" / "evidence")
    ).resolve()
    app.add_middleware(
        CORSMiddleware,
        allow_origins=os.environ.get(
            "FLOORMIND_CORS_ORIGINS",
            "http://localhost:3000,http://127.0.0.1:3000,http://localhost:5173,http://127.0.0.1:5173",
        ).split(","),
        allow_methods=["GET", "POST"],
        allow_headers=["Content-Type"],
    )

    @app.middleware("http")
    async def capture_receipt(request, call_next):
        if request.method == "POST":
            request.state.received_at = app.state.store.clock()
        return await call_next(request)

    @app.exception_handler(RequestValidationError)
    async def invalid_http_request(request, error):
        with app.state.store.transaction() as tx:
            return error_response(tx, 422, "rejected", reasons=["invalid_request"])

    @app.post("/sessions", status_code=201)
    def start_session(request: Request, body: dict = Depends(command_body)):
        with app.state.store.transaction(received_at=request.state.received_at) as tx:
            command_id = body.get("command_id")
            if not valid_command_id(command_id):
                return error_response(tx, 422, "rejected", reasons=["invalid_command_id"])
            cached = tx.response("", command_id)
            if cached is not None:
                return JSONResponse(cached[1], status_code=cached[0])
            venue_id = body.get("venue_id")
            layout = app.state.venues.get(venue_id) if isinstance(venue_id, str) else None
            mode = body.get("mode")
            replay_id = body.get("replay_id")
            replay = None
            error = None
            if layout is None:
                error = "unknown_venue"
            elif mode == "replay":
                replay = next(
                    (replay for replay in layout["camera"]["replays"] if replay["replay_id"] == replay_id),
                    None,
                )
                if replay is None:
                    error = "unknown_replay"
            elif mode != "fixture" or replay_id is not None:
                error = "invalid_session_mode"
            if not isinstance(body.get("label"), str) or type(body.get("initial_dispatch_hold")) is not bool:
                error = error or "invalid_session"
            if error:
                response = {"error": "rejected", "reasons": [error], "revision": tx.revision}
                if tx.state is not None:
                    tx.emit("command_rejected", "operator", "external", {"reasons": [error]})
                    response["revision"] = tx.revision
                tx.record_response("", command_id, 422, response)
                return JSONResponse(response, status_code=422)
            new_session(tx, layout, body, replay)
            response = {
                key: tx.state[key] for key in ("session_id", "venue_id", "mode", "footage_kind")
            }
            response["revision"] = tx.revision
            if replay:
                response["replay_id"] = replay_id
            tx.record_response("", command_id, 201, response)
            return response

    @app.get("/venue")
    def read_venue():
        with app.state.store.transaction() as tx:
            if tx.state is None:
                return wrong_session(tx)
            return app.state.venues[tx.state["venue_id"]]

    @app.get("/venues")
    def read_venues():
        return list(app.state.venues.values())

    @app.get("/venues/{venue_id}")
    def read_venue_by_id(venue_id: str):
        layout = app.state.venues.get(venue_id)
        if layout is None:
            return JSONResponse({"error": "unknown_venue"}, status_code=404)
        return layout

    @app.get("/state")
    def read_state():
        with app.state.store.transaction() as tx:
            if tx.state is None:
                return wrong_session(tx)
            maintain_world(app, tx)
            return projected_state(tx)

    @app.get("/events")
    def read_events(session_id: str, after: int = Query(0, ge=0), limit: int = Query(100, ge=1, le=100)):
        with app.state.store.transaction() as tx:
            if tx.state is None or tx.session_id != session_id:
                return wrong_session(tx)
            maintain_world(app, tx)
            events = tx.read_events(after, limit)
            return {
                "session_id": session_id,
                "events": events,
                "next_cursor": events[-1]["cursor"] if events else after,
            }

    @app.get("/health")
    def read_health():
        with app.state.store.transaction() as tx:
            maintain_world(app, tx)
            feed = projected_state(tx)["feed"] if tx.state else None
            worker = "down" if feed and feed["status"] == "worker_down" else "waiting"
            if feed and feed["worker_heartbeat_at"] and worker != "down":
                worker = "up"
            return {"db": "ok", "worker": worker, "feed": feed, "session_id": tx.session_id}

    @app.get("/evidence/{evidence_id}")
    def read_evidence(evidence_id: str):
        with app.state.store.transaction() as tx:
            meta = tx.evidence(evidence_id)
            if meta is None:
                return error_response(tx, 404, "unknown_evidence")
            return {key: value for key, value in meta.items() if key not in ("pixel_hash", "frame_sha256", "repeated_frame")}

    @app.get("/evidence/{evidence_id}/{image}")
    def read_evidence_image(evidence_id: str, image: str):
        with app.state.store.transaction() as tx:
            record = tx.evidence_record(evidence_id)
            if record is None or image not in ("frame.jpg", "crop.jpg"):
                return error_response(tx, 404, "unknown_evidence")
            if image == "crop.jpg":
                data = record["crop"]
            else:
                meta = json.loads(record["metadata"])
                data = tx.frame(meta["segment_id"], meta["frame_index"])["image"]
            return Response(data, media_type="image/jpeg", headers={"Cache-Control": "no-store"})

    def add_evidence(tx, body):
        evidence = register_evidence(tx, body, app.state.evidence_root)
        reconcile_frame_hashes(tx, evidence)
        check_feed_wall_time(tx)
        return {"evidence_id": evidence["evidence_id"]}

    def add_observation(tx, body):
        return observe(tx, body, app.state.observation_handlers)

    add_command(app, "/evidence", add_evidence, actor="perception", provenance="observed")
    add_command(app, "/observations", add_observation, actor="perception", provenance="observed")
    add_command(app, "/host/parties", party_input, actor="host", provenance="external")
    add_command(app, "/staff/checkins", staff_checkin, actor="staff", provenance="external")
    add_command(app, "/staff/{staff_id}/availability", staff_available, actor="staff", provenance="external")
    add_command(app, "/dispatch/hold", dispatch_hold, actor="operator", provenance="external")
    add_command(app, "/owner/summary", record_owner_summary, actor="agent", provenance="inferred", maintain=False)

    register_operations(app, add_command, operation_policy)
    register_timed_readiness(app, operation_policy)

    @app.get("/demo/replay")
    def demo_replay_status():
        return {"reset_enabled": bool(demo_replay_url)}

    if demo_replay_url:
        register_demo_replay(app, demo_replay_url)

    if configure:
        configure(app)
    return app


def launch_demo_replay(base_url, state, replay, evidence_root):
    if find_spec("ultralytics") is None or find_spec("cv2") is None:
        raise OSError("Replay vision dependencies are unavailable.")
    with (ROOT / replay["clip"]).open("rb") as clip:
        if clip.read(42).startswith(b"version https://git-lfs.github.com/spec/v1"):
            raise OSError("Replay clip is a Git LFS pointer.")
    ready_read, ready_write = os.pipe()
    try:
        try:
            worker = subprocess.Popen(
                [sys.executable, "-m", "floormind.replay", replay["replay_id"],
                 "--venue", state["venue_id"], "--session-id", state["session_id"],
                 "--ready-fd", str(ready_write),
                 "--base-url", base_url, "--evidence-root", str(evidence_root),
                 "--weights", os.environ.get("FLOORMIND_DEMO_WEIGHTS", "yolo26s.pt"),
                 "--playback-speed", str(state["feed"]["playback_speed"])],
                cwd=ROOT, pass_fds=(ready_write,),
            )
        finally:
            os.close(ready_write)
        if not select([ready_read], [], [], 8)[0] or os.read(ready_read, 1) != b"1":
            worker.kill()
            worker.wait()
            raise OSError("Replay worker could not open the clip and load its model.")
    finally:
        os.close(ready_read)
    Thread(target=worker.wait, daemon=True).start()


def register_demo_replay(app, base_url):
    @app.post("/demo/replay/reset", status_code=201)
    def reset_demo_replay(request: Request, body: dict = Depends(command_body)):
        command_id = body.get("command_id")
        try:
            with app.state.store.transaction(received_at=request.state.received_at) as tx:
                if not valid_command_id(command_id):
                    return error_response(tx, 422, "rejected", reasons=["invalid_command_id"])
                cached = tx.response("demo_replay_reset", command_id)
                if cached is not None and cached[1]["session_id"] == tx.session_id:
                    return JSONResponse(cached[1], status_code=cached[0])
                if tx.state is None or body.get("session_id") != tx.session_id:
                    return wrong_session(tx)
                if tx.state["mode"] != "replay":
                    return error_response(tx, 422, "rejected", reasons=["replay_session_required"])
                layout = app.state.venues[tx.state["venue_id"]]
                replay = next((item for item in layout["camera"]["replays"]
                               if item["replay_id"] == tx.state["replay_id"]), None)
                if replay is None:
                    return error_response(tx, 422, "rejected", reasons=["unknown_replay"])
                speed = tx.state["feed"]["playback_speed"]
                tx.clear_demo_history()
                new_session(tx, layout, {
                    "mode": "replay", "label": replay["replay_id"], "initial_dispatch_hold": True,
                }, replay)
                tx.state["feed"]["playback_speed"] = speed
                launch_demo_replay(base_url, tx.state, replay, app.state.evidence_root)
                result = {"session_id": tx.session_id, "revision": tx.revision}
                tx.record_response("demo_replay_reset", command_id, 201, result)
                return result
        except OSError:
            logging.getLogger(__name__).exception("Unable to start demo replay")
            return JSONResponse({"error": "replay_worker_unavailable"}, status_code=503)


def maintain_world(app, tx):
    if tx.state is None:
        return
    check_feed_wall_time(tx)
    for hook in app.state.world_hooks:
        hook(tx)


def validate_playing_feed(tx, now):
    if feed_wall_status(tx, now) != "playing":
        reason = "invalidated" if tx.assignment_deadline is not None else "evidence_not_current"
        raise CommitRejected(reason)


def valid_command_id(command_id):
    return isinstance(command_id, str) and command_id.startswith("cmd_") and len(command_id) > 4


def add_command(app, path, handler, *, actor, provenance, maintain=True, alias=None,
                gate_rejection_event=None):
    """Run an input handler in the same transaction as its events and idempotent response."""
    def record_result(tx, command_id, alias_id, status, result):
        result = {"revision": tx.revision, **result}
        if isinstance(alias_id, str):
            tx.remember(alias, alias_id, {"status": status, "body": result})
        tx.record_response(tx.session_id, command_id, status, result)
        return JSONResponse(result, status_code=status)

    def endpoint(request: Request, body: dict = Depends(command_body)):
        with app.state.store.transaction(received_at=request.state.received_at) as tx:
            if tx.state is None or body.get("session_id") != tx.session_id:
                return wrong_session(tx)
            command_id = body.get("command_id")
            if not valid_command_id(command_id):
                return error_response(tx, 422, "rejected", reasons=["invalid_command_id"])
            cached = tx.response(tx.session_id, command_id)
            if cached is not None:
                return JSONResponse(cached[1], status_code=cached[0])
            alias_id = body.get(alias) if alias else None
            if isinstance(alias_id, str):
                previous = tx.recalled(alias, alias_id)
                if previous is not None:
                    return JSONResponse(previous["body"], status_code=previous["status"])
            if maintain:
                maintain_world(app, tx)
            try:
                with tx.command(validate_playing_feed=validate_playing_feed):
                    result = handler(tx, body, **request.path_params)
                    if maintain:
                        for hook in app.state.world_hooks:
                            hook(tx)
                    return record_result(tx, command_id, alias_id, 200, result)
            except Rejected as error:
                if isinstance(error, CommitRejected):
                    tx.now = tx.clock()
                    maintain_world(app, tx)
                event_actor, event_provenance = actor, provenance
                if actor == "perception" and (body.get("actor"), body.get("provenance")) == ("fixture", "simulation"):
                    event_actor, event_provenance = "fixture", "simulation"
                event, payload = error.event, error.payload
                if gate_rejection_event and event == "command_rejected":
                    event = gate_rejection_event
                    payload = {"decision_id": body.get("decision_id"), **request.path_params, **payload}
                tx.emit(event, event_actor, event_provenance, {"reasons": error.reasons, **payload})
                result = {"error": "rejected", "reasons": error.reasons, **payload}
                return record_result(tx, command_id, alias_id, 422, result)

    app.add_api_route(path, endpoint, methods=["POST"], name=handler.__name__)


def create_replay_app():
    """Uvicorn factory for the explicit, local readiness-only integration launch."""
    from .replay_policy import ReplayReadinessPolicy

    return create_app(operation_policy=ReplayReadinessPolicy)


def create_demo_app():
    """Enable destructive replay reset for a dedicated, loopback-only demo database."""
    base_url = os.environ.get("FLOORMIND_DEMO_API", "http://127.0.0.1:8000")
    if urlparse(base_url).hostname not in {"127.0.0.1", "localhost", "::1"}:
        raise ValueError("FLOORMIND_DEMO_API must use a loopback address.")
    return create_app(db_path=os.environ["FLOORMIND_DEMO_DB"], demo_replay_url=base_url)


app = create_app()
