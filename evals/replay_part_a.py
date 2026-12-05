"""Score both local Oshxona clips against the Part A replay checkpoints."""

import argparse
import json
import os
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime
from io import BytesIO
from pathlib import Path
import re
import socket
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
from uuid import uuid4

import httpx
from PIL import Image, ImageChops, ImageStat

from floormind.timed_demo import run_timed_fixture

ROOT = Path(__file__).resolve().parents[1]
FOREGROUND = "tbl_02"
POLL_S = 0.2

# The labels come from the visual scorecard, independently of detector output.
@dataclass(frozen=True)
class ReplayCase:
    replay_id: str
    time_scale: float
    cutoff: float | None
    duration: float


CASES = (
    ReplayCase("oshxona_202812", 1.40, 24.25, 33.950),
    ReplayCase("oshxona_202702", 1.0, None, 43.717),
)

PROBE_CLIP = """
import json
import sys
import cv2

video = cv2.VideoCapture(sys.argv[1])
indices = set(map(int, sys.argv[2:]))
pts, thumbnails = [], {}
while True:
    ok, frame = video.read()
    if not ok:
        break
    index = len(pts)
    pts.append(video.get(cv2.CAP_PROP_POS_MSEC) / 1000)
    if index in indices:
        rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
        thumbnails[index] = cv2.resize(rgb, (32, 18), interpolation=cv2.INTER_AREA).tobytes().hex()
video.release()
print(json.dumps([pts, thumbnails]))
"""


@contextmanager
def local_api(directory, *, readiness=False):
    env = {**os.environ, "FLOORMIND_DB": str(directory / "state.sqlite3"),
           "FLOORMIND_EVIDENCE_ROOT": str(directory / "evidence"),
           "YOLO_CONFIG_DIR": str(directory / "yolo")}
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    address = f"http://127.0.0.1:{port}"
    entrypoint = "floormind.api:create_replay_app" if readiness else "floormind.api:app"
    command = [sys.executable, "-m", "uvicorn", entrypoint, "--host", "127.0.0.1", "--port", str(port),
               "--log-level", "warning"]
    if readiness:
        command.append("--factory")
    server = subprocess.Popen(command, cwd=ROOT, env=env)
    try:
        with httpx.Client(base_url=address) as client:
            for _ in range(50):
                try:
                    if client.get("/health").is_success:
                        break
                except httpx.ConnectError:
                    if server.poll() is not None:
                        raise RuntimeError("The evaluation API exited during startup") from None
                time.sleep(0.1)
            else:
                raise RuntimeError("The evaluation API did not start")
            yield client, address, env
    finally:
        if server.poll() is None:
            server.terminate()
        server.wait(timeout=10)


def event_history(client, session):
    events, cursor = [], 0
    while page := client.get("/events", params={"session_id": session, "after": cursor}).raise_for_status().json()["events"]:
        cursor = page[-1]["cursor"]
        events.extend(page)
    return events


def table(snapshot, table_id):
    return next(item for item in snapshot["tables"] if item["table_id"] == table_id)


def capture_replay(client, address, env, args, case):
    command = [args.worker_python, "-m", "floormind.replay", case.replay_id, "--base-url", address,
               "--clip-root", str(args.clip_root), "--weights", str(args.weights), "--device", args.device]
    snapshots = []
    previous_response = client.get("/state")
    previous_session = previous_response.json()["session_id"] if previous_response.is_success else None
    with subprocess.Popen(command, cwd=ROOT, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True) as worker:
        try:
            expires = time.monotonic() + 180
            while worker.poll() is None and time.monotonic() < expires:
                response = client.get("/state")
                if response.is_success:
                    snapshot = response.json()
                    if snapshot["session_id"] != previous_session and snapshot["replay_id"] == case.replay_id:
                        snapshots.append(snapshot)
                time.sleep(POLL_S)
            if worker.poll() is None:
                raise RuntimeError(f"{case.replay_id} exceeded the local evaluation timeout")
            output, _ = worker.communicate()
        finally:
            if worker.poll() is None:
                worker.kill()
                worker.wait(timeout=10)
    if worker.returncode:
        raise RuntimeError(f"{case.replay_id} failed: {output.strip()}")
    match = re.search(r"ended after ([\d.]+) source seconds \(frame (\d+)\)", output)
    if not match:
        raise RuntimeError(f"Could not read replay completion from {output.strip()!r}")
    return snapshots, float(match[1]), int(match[2])


def score_replay(client, args, case, labels, snapshots, duration, final_index):
    final = client.get("/state").raise_for_status().json()
    session = final["session_id"]
    venue = client.get("/venue").raise_for_status().json()
    setup = next(item for item in venue["camera"]["replays"] if item["replay_id"] == case.replay_id)
    assert (setup["time_scale"], setup["usable_until_s"]) == (case.time_scale, case.cutoff)
    assert abs(duration - case.duration) < 0.1
    assert final["replay_id"] == case.replay_id and final["footage_kind"] == "real"
    assert final["feed"]["status"] == "ended" and final["feed"]["playback_speed"] == 1
    assert venue["camera"]["readiness_mode"] == "off"
    assert (table(final, FOREGROUND)["occupancy"], table(final, FOREGROUND)["reason"]) == ("unknown", "feed_ended")
    if case.cutoff is not None:
        assert final["feed"]["last_new_frame_video_s"] / case.time_scale < case.cutoff

    events = event_history(client, session)
    assert events[0]["type"] == "session_started" and events[0]["video_time_s"] == 0
    assert not ({"likely_departure", "task_resolved", "task_outcome_updated"} & {event["type"] for event in events})
    assert all(event["payload"]["status"] in ("playing", "ended")
               for event in events if event["type"] == "feed_status_changed")
    assert all(not final[name] for name in ("waiting_parties", "staff", "incidents", "decisions", "candidates", "tasks"))
    table_ids = [item["table_id"] for item in venue["tables"]]
    assert [item["table_id"] for item in final["tables"]] == table_ids
    changes = [event for event in events if event["type"] == "table_state_changed"]
    occupied, ended = changes
    assert (ended["payload"]["occupancy"], ended["payload"]["reason"], ended["provenance"]) == ("unknown", "feed_ended", "inferred")
    assert ended["payload"]["table_id"] == FOREGROUND
    assert occupied["payload"]["occupancy"] == "occupied" and 5 <= occupied["video_time_s"] <= 5.5
    reading = occupied["payload"]
    assert (occupied["actor"], occupied["provenance"], reading["table_id"]) == ("perception", "observed", FOREGROUND)
    assert reading["readiness"] in (None, "unknown") and reading["occupant_count"] is None
    evidence = reading["evidence_id"]
    metadata = client.get(f"/evidence/{evidence}").raise_for_status().json()
    assert (metadata["session_id"], metadata["table_id"], metadata["camera_id"], metadata["source_kind"]) == (
        session, FOREGROUND, "cam_oshxona_1", "camera_real",
    )
    assert metadata["video_time_s"] == occupied["video_time_s"]
    assert metadata["segment_id"] == occupied["segment_id"] == setup["segment_id"]
    frame_index = metadata["frame_index"]
    probe = subprocess.check_output([args.worker_python, "-c", PROBE_CLIP,
                                     str(args.clip_root / setup["clip"]), str(frame_index)],
                                    text=True, timeout=30)
    pts, thumbnails = json.loads(probe)
    usable_last_index = max(index for index, seconds in enumerate(pts) if case.cutoff is None or seconds < case.cutoff)
    assert final_index == usable_last_index and 0 <= frame_index <= final_index
    assert abs(metadata["video_time_s"] - pts[frame_index] * case.time_scale) < 0.0001
    frames = []
    for image in ("frame.jpg", "crop.jpg"):
        response = client.get(f"/evidence/{evidence}/{image}").raise_for_status()
        assert response.headers["content-type"] == "image/jpeg" and response.content.startswith(b"\xff\xd8")
        with Image.open(BytesIO(response.content)) as decoded:
            frames.append(decoded.convert("RGB"))
    full, crop = frames
    thumbnail = Image.frombytes("RGB", (32, 18), bytes.fromhex(thumbnails[str(frame_index)]))
    assert max(ImageStat.Stat(ImageChops.difference(full.resize(thumbnail.size, Image.Resampling.BOX), thumbnail)).mean) <= 5
    layout = next(item for item in venue["tables"] if item["table_id"] == FOREGROUND)
    x, y = zip(*layout["region"]["seating_polygon"], strict=True)
    expected_crop = full.crop((min(x), min(y), max(x) + 1, max(y) + 1))
    assert crop.size == expected_crop.size
    assert max(ImageStat.Stat(ImageChops.difference(crop, expected_crop)).mean) <= 5

    checks, timed = [], []
    playing = [snapshot for snapshot in snapshots if snapshot["feed"]["status"] == "playing"]
    for snapshot in [*snapshots, final]:
        for entry in snapshot["tables"]:
            assert entry["readiness"] in (None, "unknown")
            if not entry["monitored"]:
                assert (entry["occupancy"], entry["reason"]) == ("unknown", "not_monitored")
    for file_time, label in labels:
        source_time = file_time * case.time_scale
        sample = next((snapshot for snapshot in playing if source_time <= snapshot["video_time_s"] <= source_time + 1), None)
        result = {"file_time_s": file_time, "expected_occupancy": label, "actual_occupancy": None}
        if sample is not None:
            reading = table(sample, FOREGROUND)
            result.update(actual_occupancy=reading["occupancy"], source_time_s=sample["video_time_s"], reason=reading["reason"])
            timed.append((sample["feed"]["last_new_frame_video_s"],
                          datetime.fromisoformat(sample["feed"]["last_new_frame_at"])))
        checks.append(result)
    scorable = sum(check["expected_occupancy"] != "unscorable" for check in checks)
    correct = sum(check["actual_occupancy"] == check["expected_occupancy"] or
                  (check["expected_occupancy"] == "blocked" and check.get("reason") == "view_blocked") for check in checks)
    captured = sum(check["actual_occupancy"] is not None for check in checks)
    if len(timed) < 2:
        raise RuntimeError(f"{case.replay_id} did not capture enough interior samples to score timing")
    source_elapsed = timed[-1][0] - timed[0][0]
    wall_elapsed = (timed[-1][1] - timed[0][1]).total_seconds()
    five_second_sample = next((item["feed"] for item in playing if item["feed"]["last_new_frame_video_s"] is not None
                              and timed[0][0] + 5 <= item["feed"]["last_new_frame_video_s"] <= timed[0][0] + 6), None)
    if five_second_sample is None:
        raise RuntimeError(f"{case.replay_id} did not capture a five-second timing interval")
    five_feed = five_second_sample
    windows = [timed, [timed[0], (five_feed["last_new_frame_video_s"], datetime.fromisoformat(five_feed["last_new_frame_at"]))]]
    interval_errors = [abs((end[1] - start[1]).total_seconds() - (end[0] - start[0]))
                       for window in windows for start, end in zip(window, window[1:])]
    maximum_drift = max(*interval_errors, abs(wall_elapsed - source_elapsed))
    return {"replay_id": case.replay_id, "session_id": session, "venue_id": final["venue_id"], "table_ids": table_ids,
            "camera_id": venue["camera"]["camera_id"], "checkpoint_results": checks,
            "correct": correct, "scorable": scorable, "captured": captured, "scheduled": len(checks),
            "occupancy_initialized_source_s": occupied["video_time_s"], "duration_source_s": duration,
            "last_frame_index": final_index, "evidence_ids": [evidence],
            "elapsed_source_s": round(source_elapsed, 3), "elapsed_wall_s": round(wall_elapsed, 3),
            "max_interval_drift_s": round(maximum_drift, 3),
            "passed": scorable > 0 and correct == scorable and captured == len(checks) and maximum_drift <= 1}


def score_fixture_latency(client, evidence_root, runs):
    samples = []
    for _ in range(runs):
        result = run_timed_fixture(client, "check_readiness", evidence_root=evidence_root)
        assigned, = [event for event in event_history(client, result["session_id"]) if event["type"] == "task_assigned"]
        received = datetime.fromisoformat(assigned["received_at"])
        committed = datetime.fromisoformat(assigned["committed_at"])
        samples.append({"session_id": result["session_id"], "commit_ms": round((committed - received).total_seconds() * 1000, 3),
                        "fixture_cue_to_actionable_api_ms": result["fixture_cue_to_actionable_api_ms"]})
    return {"provenance": "simulation", "target_commit_ms": 50, "samples": samples,
            "passed": all(0 <= sample["commit_ms"] < 50 for sample in samples) if samples else None}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--weights", type=Path, required=True, help="Local YOLO26s weights")
    parser.add_argument("--worker-python", default=sys.executable, help="Python with OpenCV, Ultralytics and ByteTrack dependencies")
    parser.add_argument("--clip-root", type=Path, default=ROOT, help="Root for paths in the venue layout")
    parser.add_argument("--device", default="cpu")
    parser.add_argument("--timed-runs", type=int, default=5, help="Number of real-wall T1 fixture samples")
    parser.add_argument("--output", type=Path, help="Write the JSON report to this path")
    args = parser.parse_args()
    args.weights, args.clip_root = args.weights.resolve(), args.clip_root.resolve()
    if not args.weights.is_file():
        parser.error("--weights must point to a local model file")
    if args.timed_runs < 0:
        parser.error("--timed-runs must be nonnegative")
    revision = subprocess.check_output(["git", "rev-parse", "--short", "HEAD"], cwd=ROOT, text=True).strip()
    labels = json.loads(Path(__file__).with_name("oshxona_labels.json").read_text())
    with TemporaryDirectory(prefix="floormind-replay-eval-") as directory, local_api(Path(directory)) as (client, address, env):
        report = []
        for case in CASES:
            report.append(score_replay(client, args, case, labels[case.replay_id], *capture_replay(client, address, env, args, case)))
            if len(report) == 2:
                assert report[0]["session_id"] != report[1]["session_id"]
                for key in ("venue_id", "camera_id", "table_ids"):
                    assert report[0][key] == report[1][key]
                assert client.get("/events", params={"session_id": report[0]["session_id"]}).status_code == 409
                assert client.get(f"/evidence/{report[0]['evidence_ids'][0]}").status_code == 404
        restarted = client.post("/sessions", json={"command_id": f"cmd_{uuid4().hex}", "venue_id": "venue_oshxona",
                                "mode": "replay", "replay_id": CASES[-1].replay_id, "label": "Acceptance reset",
                                "initial_dispatch_hold": True}).raise_for_status().json()["session_id"]
        reset = client.get("/state").raise_for_status().json()
        assert restarted != report[-1]["session_id"] and reset["video_time_s"] == 0
        assert all(entry["occupancy"] == "unknown" and entry["evidence_id"] is None for entry in reset["tables"])
        assert client.get("/events", params={"session_id": report[-1]["session_id"]}).status_code == 409
        latency = score_fixture_latency(client, Path(env["FLOORMIND_EVIDENCE_ROOT"]), args.timed_runs)
    payload = {"revision": revision, "device": args.device, "poll_interval_s": POLL_S, "replays": report,
               "label_source": labels["source"], "replay_session_reset": "passed", "t1_fixture_latency": latency,
               "real_departure_delivery": "unverified"}
    output = json.dumps(payload, indent=2) + "\n"
    if args.output:
        args.output.write_text(output)
    print(output, end="")
    return 0 if all(run["passed"] for run in report) and latency["passed"] is not False else 1


if __name__ == "__main__":
    raise SystemExit(main())
