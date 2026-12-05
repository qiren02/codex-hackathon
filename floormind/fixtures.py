"""Play fixture world inputs over the public HTTP API."""

import argparse
import json
import os
import time
from dataclasses import dataclass
from pathlib import Path
from uuid import uuid4

import httpx
from PIL import Image, ImageDraw

from .state import timestamp, utc_now

ROOT = Path(__file__).resolve().parent.parent


@dataclass
class FixtureRun:
    session_id: str
    steps: list[dict]


def render_evidence(root, name, session_id, venue, body):
    directory = root / session_id
    directory.mkdir(parents=True, exist_ok=True)
    image_path = directory / f"frame_{body['frame_index']}.jpg"
    image = Image.new("RGB", (venue["camera"]["frame_width"], venue["camera"]["frame_height"]), "#212b36")
    draw = ImageDraw.Draw(image)
    draw.text((48, 44), f"{name.upper()}  SIMULATION", fill="#f6c434", font_size=44)
    draw.text((48, 102), f"Source time {body['video_time_s']:g}s  |  Frame {body['frame_index']}",
              fill="white", font_size=26)
    for table in venue["tables"]:
        draw.polygon([tuple(point) for point in table["region"]["seating_polygon"]], outline="#7a9cb9", width=4)
        tabletop = [tuple(point) for point in table["region"]["tabletop_polygon"]]
        draw.polygon(tabletop, fill="#897642")
        draw.text(tabletop[0], table["label"], fill="white", font_size=24)
    image.save(image_path, format="JPEG", quality=90)

    table = next(table for table in venue["tables"] if table["table_id"] == body["table_id"])
    horizontal, vertical = zip(*table["region"]["seating_polygon"], strict=True)
    crop_path = directory / f"{body['evidence_id']}_crop.jpg"
    image.crop((min(horizontal), min(vertical), max(horizontal), max(vertical))).save(crop_path, format="JPEG")
    return {"frame": str(image_path.relative_to(root)), "crop": str(crop_path.relative_to(root))}


def load_fixture(fixture):
    fixture_path = Path(fixture)
    if not fixture_path.is_file():
        fixture_path = ROOT / "fixtures" / f"{fixture}.json"
    return fixture_path.stem, json.loads(fixture_path.read_text())


def prepare_step(step, name, session_id, venue, root, clock):
    path = step["path"]
    body = step["body"].copy()
    if path in ("/observations", "/evidence"):
        body.update(actor="fixture", provenance="simulation")
    if path == "/observations" and body.get("kind") == "likely_departure":
        body.setdefault("cue_started_at", timestamp(clock()))
    if path == "/evidence" and "files" not in body:
        body["files"] = render_evidence(root, name, session_id, venue, body)
    return path, body


def play_fixture(client, fixture, *, evidence_root=None, on_step=None, step_delay=0, clock=utc_now):
    """Send the fixture's explicit input sequence and report each accepted step."""
    name, script = load_fixture(fixture)
    root = Path(evidence_root or os.environ.get("FLOORMIND_EVIDENCE_ROOT", ROOT / ".floormind" / "evidence"))
    nonce = uuid4().hex
    started = client.post("/sessions", json={**script["session"], "command_id": f"cmd_{nonce}_start"})
    started.raise_for_status()
    session_id = started.json()["session_id"]
    response = client.get("/venue")
    response.raise_for_status()
    venue = response.json()

    for number, step in enumerate(script["steps"]):
        path, body = prepare_step(step, name, session_id, venue, root, clock)
        response = client.post(path, json={"session_id": session_id, "command_id": f"cmd_{nonce}_{number}", **body})
        response.raise_for_status()
        if on_step:
            on_step(step, response.json())
        if step_delay:
            time.sleep(step_delay)
    return FixtureRun(session_id, script["steps"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("fixture", help="Fixture name or path to the world-input JSON")
    parser.add_argument("--base-url", default="http://127.0.0.1:8000")
    parser.add_argument("--evidence-root", type=Path)
    parser.add_argument("--step-delay", type=float, default=0.5)
    args = parser.parse_args()
    if args.step_delay < 0:
        parser.error("--step-delay must be nonnegative")
    with httpx.Client(base_url=args.base_url) as client:
        try:
            run = play_fixture(client, args.fixture, evidence_root=args.evidence_root, step_delay=args.step_delay)
        except httpx.HTTPStatusError as error:
            parser.exit(1, f"{error.request.method} {error.request.url.path}: {error.response.text}\n")
    print(run.session_id)


if __name__ == "__main__":
    main()
