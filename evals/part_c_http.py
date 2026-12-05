"""Exercise the actual Part C worker and owner publisher against local Part A HTTP."""

import argparse
import json
import subprocess
import time
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

from evals.replay_part_a import ROOT, event_history, local_api
from floormind.fixtures import play_fixture, render_evidence
from floormind.state import timestamp, utc_now

NODE = """
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [checkout, address, operation] = process.argv.slice(1);
const load = file => import(pathToFileURL(join(checkout, 'part-c', file)).href);
const { StateClient } = await load('client.mjs');
const client = new StateClient(address);
const writes = [];
const send = client.write.bind(client);
client.write = async (path, body) => {
    try {
        const response = await send(path, body);
        writes.push({ path, body, status: 200, response });
        return response;
    } catch (error) {
        writes.push({ path, body, status: error.status, response: error.body });
        throw error;
    }
};

if (operation === 'owner') {
    const { publishOwnerSummary } = await load('owner.mjs');
    const state = await client.state();
    await publishOwnerSummary(client, {state, events: await client.history(state.session_id)});
} else {
    const { createPartCWorker } = await load('operations.mjs');
    const { rehearsalModel } = await load('fixture/model.mjs');
    const worker = createPartCWorker({client, model: rehearsalModel()});
    for (let pass = 0; pass < 3; pass++) {
        await worker.poll();
        await worker.idle();
    }
    worker.stop();
}
console.log(JSON.stringify(writes));
"""


def run_part_c(checkout, address, operation="worker"):
    result = subprocess.run(["node", "--input-type=module", "-e", NODE, str(checkout), address, operation],
                            cwd=ROOT, text=True, capture_output=True, timeout=20)
    if result.returncode:
        raise RuntimeError(result.stderr or result.stdout)
    return json.loads(result.stdout)


def command(client, path, session_id=None, **body):
    payload = {"command_id": f"cmd_eval_{uuid4().hex}", **body}
    if session_id is not None:
        payload["session_id"] = session_id
    return client.post(path, json=payload).raise_for_status().json()


def snapshot(client):
    return client.get("/state").raise_for_status().json()


def timed_case(client, evidence_root, address, checkout, case, *, enabled):
    # These images are labeled schematics. Camera provenance exercises the replay
    # wire and policy gates with a controlled cue, never with a real departure claim.
    session = command(client, "/sessions", venue_id="venue_oshxona", mode="replay",
                      replay_id="oshxona_202812", label="CONTROLLED TEST: simulated cue, no real departure",
                      initial_dispatch_hold=False)["session_id"]
    venue = client.get("/venue").raise_for_status().json()
    command(client, "/staff/checkins", session, staff_id="stf_aisha", name="Aisha", role="server", status="in")
    if case == "unavailable_staff":
        command(client, "/staff/stf_aisha/availability", session, available=False)
    source = {"actor": "perception", "provenance": "observed"}
    table = "tbl_02"

    def sample(video_time_s, index):
        frame = {"segment_id": "seg_1", "video_time_s": video_time_s, "frame_index": index}
        command(client, "/observations", session, kind="heartbeat", playback="playing", playback_speed=1,
                **frame, **source)
        proof = {**frame, "evidence_id": f"evd_{uuid4().hex[:16]}", "table_id": table,
                 "camera_id": "cam_oshxona_1", "source_kind": "camera_real"}
        files = render_evidence(evidence_root, "CONTROLLED TEST", session, venue, proof)
        command(client, "/evidence", session, **proof, **source, files=files)
        return proof["evidence_id"]

    seated = sample(5, 150)
    command(client, "/observations", session, **source, kind="table_observation", table_id=table,
            video_time_s=5, evidence_id=seated, occupancy="occupied", occupant_count=None,
            readiness=None, confidence=0.95, reason="seated_person_5s")
    departure = sample(7, 210)
    cue = command(client, "/observations", session, **source, kind="likely_departure",
                  observation_id="obs_controlled_cue", table_id=table, video_time_s=7, evidence_id=departure,
                  cue_started_at=timestamp(utc_now()), visibility="usable", confidence=0.7 if case == "wait" else 0.95,
                  detections={"complete_departure": True, "seated_remaining": 0})
    if case == "invalidated":
        returned = sample(8, 240)
        command(client, "/observations", session, **source, kind="likely_departure_invalidated", observation_id="obs_returned",
                invalidates_observation_id="obs_controlled_cue", table_id=table, video_time_s=8,
                evidence_id=returned, reason="guest_returned")
    if case == "expired":
        assert snapshot(client)["incidents"][0]["status"] == "open"
        deadline = datetime.fromisoformat(cue["expires_at"])
        # Keep liveness and source evidence current while the wall-clock TTL runs out.
        step = 0
        while (remaining := (deadline - utc_now()).total_seconds()) > 0:
            time.sleep(min(remaining, 1))
            step += 1
            command(client, "/observations", session, kind="heartbeat", segment_id="seg_1",
                    video_time_s=7 + step * 0.25, frame_index=210 + step, playback="playing", playback_speed=1,
                    **source)
    writes = run_part_c(checkout, address)
    actions = [write for write in writes if write["path"] == "/actions"]
    state = snapshot(client)
    if case == "check":
        action, = actions
        assert action["body"]["proposal_id"].startswith("prp_")
        if enabled:
            task, = state["tasks"]
            assert action["response"]["task_id"] == task["task_id"] and action["response"]["result"] == "assigned"
            assert (task["task_type"], task["assignee_staff_id"], task["verification"]) == ("readiness_check", "stf_aisha", None)
            assert len([event for event in event_history(client, session) if event["type"] == "task_assigned"]) == 1
        else:
            assert action["status"] == 422 and action["response"]["reasons"] == ["policy_unavailable"]
    elif case == "wait":
        assert any(item["kind"] == "timed_check" and item["choice"] == "wait" for item in state["decisions"])
        assert not actions
    elif case == "invalidated":
        assert state["incidents"][0]["status"] == "invalidated" and not actions
    elif case == "expired":
        assert state["feed"]["status"] == "playing"
        assert state["incidents"][0]["status"] == "expired"
        assert any(person["eligible_for_new_task"] for person in state["staff"])
        late, = [item for item in state["decisions"] if item["kind"] == "timed_check"]
        assert (late["incident_id"], late["status"], late["commit_result"]) == (cue["incident_id"], "late", None)
        events = event_history(client, session)
        assert any(event["type"] == "incident_expired" and event["payload"]["incident_id"] == cue["incident_id"]
                   for event in events)
        assert not actions and not state["candidates"] and all(event["type"] != "task_assigned" for event in events)
    else:
        action, = actions
        assert action["response"]["result"] == "pending"
        assert "assignee_staff_id" not in action["body"]
    assert len(state["tasks"]) == int(enabled and case == "check")
    print(f"T1 controlled {case}, opt-in policy {enabled}: {len(state['tasks'])} tasks", flush=True)


def clearing_case(client, evidence_root, address, checkout, fixture, expected_order):
    world = json.loads((ROOT / "fixtures" / f"{fixture}.json").read_text())
    release = next(index for index, step in enumerate(world["steps"])
                   if step["path"] == "/dispatch/hold" and not step["body"]["hold"])
    world["steps"] = world["steps"][:release + 1]
    path = evidence_root.parent / f"{fixture}-through-release.json"
    path.write_text(json.dumps(world))
    checkpoints = []

    def observe(step, _):
        body = step["body"]
        first_rank = (body.get("kind") == "table_observation" and body.get("table_id") == "tbl_04"
                      and body.get("video_time_s") == 45)
        if not first_rank and step["path"] not in ("/host/parties", "/dispatch/hold"):
            return
        writes = run_part_c(checkout, address)
        state = snapshot(client)
        candidates = {candidate["candidate_id"]: candidate["table_id"] for candidate in state["candidates"]}
        assert len(candidates) == 2 and all(item["status"] == "pending" for item in state["candidates"])
        assert not state["tasks"] and state["ranking"]["status"] == "current"
        actual = [candidates[item] for item in state["ranking"]["candidate_ids"]]
        if step["path"] != "/dispatch/hold":
            assert state["dispatch_hold"]["hold"]
            assert any(write["path"] == "/decisions" and write["response"]["ranking_published"] for write in writes)
            assert actual == (["tbl_01", "tbl_02"] if first_rank else expected_order)
        else:
            assert not state["dispatch_hold"]["hold"] and actual == expected_order
            assert any(write["path"].endswith("/assign") and write["status"] == 422
                       and write["response"]["reasons"] == ["verification_required"] for write in writes)
        checkpoints.append(actual)

    play_fixture(client, path, evidence_root=evidence_root, on_step=observe)
    assert len(checkpoints) == 3
    print(f"{fixture.upper()}: {expected_order}, two pending under hold, release blocked by verification_required", flush=True)


def owner_cases(client, evidence_root, address, checkout):
    f0 = play_fixture(client, "f0", evidence_root=evidence_root)
    assert snapshot(client)["owner_summary"] == {"status": "unavailable"}
    run_part_c(checkout, address, "owner")
    insufficient = snapshot(client)["owner_summary"]
    assert insufficient["status"] == "insufficient_evidence" and insufficient["coverage"]["known_s"] == 0
    assert insufficient["sample_size"] == 0 and insufficient["evidence_ids"] == []
    command(client, "/owner/summary", f0.session_id, status="unavailable", summary_id="sum_unavailable")
    assert snapshot(client)["owner_summary"] == {"status": "unavailable", "summary_id": "sum_unavailable"}

    session = command(client, "/sessions", venue_id="venue_oshxona", mode="fixture", label="O1 coverage test",
                      initial_dispatch_hold=True)["session_id"]
    venue = client.get("/venue").raise_for_status().json()
    source = {"actor": "fixture", "provenance": "simulation"}
    for seconds in (0, 10, 21):
        frame = {"segment_id": "seg_1", "video_time_s": seconds, "frame_index": seconds * 30}
        command(client, "/observations", session, kind="heartbeat", playback="playing", playback_speed=1,
                **frame, **source)
        for table in venue["tables"]:
            proof = {**frame, "evidence_id": f"evd_{uuid4().hex[:16]}", "table_id": table["table_id"],
                     "camera_id": "cam_oshxona_1", "source_kind": "fixture_script"}
            files = render_evidence(evidence_root, "O1 COVERAGE", session, venue, proof)
            command(client, "/evidence", session, **source, **proof, files=files)
            command(client, "/observations", session, **source, kind="table_observation", table_id=table["table_id"],
                    video_time_s=seconds, evidence_id=proof["evidence_id"], occupancy="vacant", occupant_count=0,
                    readiness="ready", confidence=0.95, reason="tabletop_clear")
        if seconds == 0:
            for size in (2, 2, 4):
                command(client, "/host/parties", session, size=size, status="waiting", source="host")
    assert not any(event["type"] == "table_evidence_refreshed" for event in event_history(client, session))
    run_part_c(checkout, address, "owner")
    available = snapshot(client)["owner_summary"]
    assert available["status"] == "available" and available["sample_size"] == 3
    assert "simulation" in available["source"] and available["evidence_ids"]
    assert (available["coverage"]["known_s"], available["coverage"]["unknown_s"]) == (15, 6)
    print("O1: available and insufficient via Part C publisher; unavailable and silent-refresh coverage verified", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--part-c-checkout", type=Path, required=True, help="Checkout containing the reviewed part-c/ worker")
    checkout = parser.parse_args().part_c_checkout.resolve()
    if not (checkout / "part-c/operations.mjs").exists():
        parser.error("--part-c-checkout must contain part-c/operations.mjs")
    with TemporaryDirectory(prefix="floormind-part-c-http-") as directory:
        base = Path(directory)
        with local_api(base / "default") as (client, address, env):
            timed_case(client, Path(env["FLOORMIND_EVIDENCE_ROOT"]), address, checkout, "check", enabled=False)
        with local_api(base / "readiness", readiness=True) as (client, address, env):
            evidence_root = Path(env["FLOORMIND_EVIDENCE_ROOT"])
            for case in ("check", "wait", "invalidated", "unavailable_staff", "expired"):
                timed_case(client, evidence_root, address, checkout, case, enabled=True)
            clearing_case(client, evidence_root, address, checkout, "f1", ["tbl_02", "tbl_01"])
            clearing_case(client, evidence_root, address, checkout, "f1b", ["tbl_01", "tbl_02"])
            owner_cases(client, evidence_root, address, checkout)


if __name__ == "__main__":
    main()
